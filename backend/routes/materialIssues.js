"use strict";

/**
 * backend/routes/materialIssues.js
 *
 * Material / Stock Issue routes — multi-item cart model.
 *
 * Document numbering:
 *   Normal issue  →  ISS-YYYY-NNNNN
 *   Under ExB     →  ExB-ISS-YYYY-NNNNN
 *
 * Tables touched:
 *   dbo.MaterialIssues       — header (company, project, fin year, date, reason)
 *   dbo.MaterialIssueItems   — line items (item, uom, qty, per-line remarks)
 *   dbo.StockLedger          — one OUT row per line item on create
 *   dbo.DocNumberSequence    — doc number locking
 */

const express = require("express");
const { parseId } = require("../middleware/validateRequest");
const router = express.Router();
const apiRateLimit = require("../middleware/apiRateLimit");
router.use(apiRateLimit);
const { getPool, sql } = require("../db");
const authenticateToken = require("../middleware/auth");
const { ledgerQtyInBaseSql, loadUomConverter, itemBaseUoms, roundQty } = require("../services/uomConversion");
const { projectPredicate, projectAllowed, assertProjectAllowed } = require("../services/projectScope");
const rateLimit = require("../middleware/rateLimiter");
const routeLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 1000, message: { error: "Too many requests, please try again later." } });
router.use(routeLimiter);
const { cache } = require("../middleware/cache");
const { bumpCacheVersion } = require("../redis");
const { transition, writeAuditLog } = require("../services/approvalService");
const { snapshotRow, recordAmendment } = require("../services/amendmentLog");
const { requirePageRight } = require("../middleware/requirePageRight");
const { makeColumnProbe } = require("../services/columnProbe");
const {
  lockNextDocNumber,
  backPatchRecordId,
  resolveDocTypeId,
  previewNextDocNumber,
} = require("../utils/docNumberLock");

// ── helpers ───────────────────────────────────────────────────────────────────

async function resolveIssueDocTypeId(pool, rootExBDocNo) {
  const prefix = rootExBDocNo ? "ExB-ISS" : "ISS";
  return resolveDocTypeId(pool, sql, prefix);
}

async function resolveMainGodownId(pool) {
  try {
    const res = await pool
      .request()
      .query(
        "SELECT TOP 1 GodownID FROM dbo.Godowns WHERE IsMain = 1 AND IsDeleted = 0 ORDER BY GodownID",
      );
    return res.recordset[0]?.GodownID || null;
  } catch {
    return null;
  }
}

// ── GET /companies ────────────────────────────────────────────────────────────
router.get("/companies", authenticateToken, async (req, res) => {
  try {
    const pool = getPool();
    const result = await pool.request().query(`
      SELECT id, name, short_name
      FROM   dbo.enterprise
      WHERE  business_type = 'E' AND (status IS NULL OR status = 'Active')
      ORDER  BY name
    `);
    res.json(result.recordset);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Any route with :id — refuse an issue whose project is outside the user's
// scope. /prefill/:type/:id uses :id for a GRN/MR/Work Done source instead.
router.param("id", async (req, res, next, id) => {
  if (!req.projectScope || req.path.startsWith("/prefill/")) return next();
  const issueId = parseInt(id, 10);
  if (!Number.isFinite(issueId)) return next();
  try {
    const r = await getPool().request().input("id", sql.Int, issueId)
      .query("SELECT ProjectId FROM dbo.MaterialIssues WHERE IssueId = @id");
    if (r.recordset.length && !projectAllowed(req.projectScope, r.recordset[0].ProjectId)) {
      return res.status(403).json({ error: "You don't have access to this project." });
    }
    next();
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── GET /projects ─────────────────────────────────────────────────────────────
router.get("/projects", authenticateToken, async (req, res) => {
  try {
    const pool = getPool();
    const result = await pool.request().query(`
      SELECT id, name, short_name, company_id, belongs_to,
             (SELECT STRING_AGG(CAST(pc.CompanyId AS NVARCHAR(20)), ',')
                FROM dbo.ProjectCompanies pc WHERE pc.ProjectId = enterprise.id) AS tagged_company_ids
      FROM   dbo.enterprise
      WHERE  business_type = 'P' AND (discontinue = 0 OR discontinue IS NULL)${projectPredicate(req.projectScope, "id")}
      ORDER  BY name
    `);
    res.json(result.recordset);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── GET /fin-years ────────────────────────────────────────────────────────────
router.get("/fin-years", authenticateToken, async (req, res) => {
  try {
    const pool = getPool();
    const result = await pool.request().query(`
      SELECT FId AS id, FName AS name, FStartDate AS startDate, FEndDate AS endDate,
             FStatus AS isActive, FisLocked AS isLocked
      FROM   dbo.FinYear
      ORDER  BY FStartDate DESC
    `);
    res.json(result.recordset);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── GET /godowns ──────────────────────────────────────────────────────────────
router.get("/godowns", authenticateToken, async (req, res) => {
  try {
    const pool = getPool();
    const result = await pool.request().query(`
      SELECT GodownID AS id, GodownName AS name, GodownCode AS code,
             ShortDesc AS shortDesc, IsMain AS isMain,
             EnterpriseID AS companyId, ProjectID AS projectId
      FROM   dbo.Godowns
      WHERE  IsDeleted = 0
      ORDER  BY IsMain DESC, GodownName
    `);
    res.json(result.recordset);
  } catch (err) {
    res.status(500).json({ error: "Failed to fetch godowns" });
  }
});

// ── GET /item-options ─────────────────────────────────────────────────────────
// Optional ?godownId=N filters stock to that godown only.
router.get("/item-options", authenticateToken, async (req, res) => {
  try {
    const pool = getPool();
    const godownId = req.query.godownId
      ? parseInt(req.query.godownId, 10)
      : null;

    const colCheck = await pool.request().query(`
      SELECT COUNT(1) AS cnt FROM sys.columns
      WHERE object_id = OBJECT_ID(N'dbo.Item_Master_Group') AND name = N'M_UOM'
    `);
    const hasUOM = colCheck.recordset[0].cnt > 0;
    const ccCheck = await pool.request().query(`
      SELECT COUNT(1) AS cnt FROM sys.columns
      WHERE object_id = OBJECT_ID(N'dbo.Item_Master_Group') AND name = N'M_CostCenterId'
    `);
    const hasCC = ccCheck.recordset[0].cnt > 0;
    const activeCheck = await pool.request().query(`
      SELECT COUNT(1) AS cnt FROM sys.columns
      WHERE object_id = OBJECT_ID(N'dbo.Item_Master_Group') AND name = N'M_IsActive'
    `);
    const hasActive = activeCheck.recordset[0].cnt > 0;

    const req2 = pool.request();
    const godownFilter = godownId
      ? (req2.input("GodownID", sql.Int, godownId),
        "AND sl.GodownID = @GodownID")
      : "";

    const result = await req2.query(`
      SELECT img.M_Id, img.M_Name, img.M_Group,
             ${hasActive ? "ISNULL(img.M_IsActive, 1) AS M_IsActive," : "CAST(1 AS BIT) AS M_IsActive,"}
             ${hasCC ? "img.M_CostCenterId," : "NULL AS M_CostCenterId,"}
             ${hasCC ? "cc.Name AS CostCenterName," : "NULL AS CostCenterName,"}
             -- In the item's own unit (M_UOM): stock kept in another unit is converted, not added as it stands.
             ISNULL(SUM(CASE WHEN sl.Type='IN'  THEN sl.Qty * cv.Factor ELSE 0 END), 0)
           - ISNULL(SUM(CASE WHEN sl.Type='OUT' THEN sl.Qty * cv.Factor ELSE 0 END), 0)
             AS AvailableStock,
             -- Resolve DefaultUOM to a valid UOMCode.
             -- StockLedger.UOM can be a display name (e.g. "Bag") not a code.
             -- The item master's M_UOM first, since the balance is in it; else the ledger's unit by code, then name.
             COALESCE(
               ${
                 hasUOM
                   ? `(SELECT TOP 1 u.UOMCode FROM dbo.UOMMaster u
                WHERE u.UOMCode = img.M_UOM OR u.UOMName = img.M_UOM),`
                   : ""
               }
               (SELECT TOP 1 u.UOMCode FROM dbo.UOMMaster u
                WHERE u.UOMCode = MAX(sl.UOM) AND MAX(sl.UOM) IS NOT NULL AND MAX(sl.UOM) <> ''),
               (SELECT TOP 1 u.UOMCode FROM dbo.UOMMaster u
                WHERE u.UOMName = MAX(sl.UOM) AND MAX(sl.UOM) IS NOT NULL AND MAX(sl.UOM) <> '')
             ) AS DefaultUOM
      FROM   dbo.Item_Master_Group img
      LEFT JOIN dbo.StockLedger sl
        ON  CONVERT(NVARCHAR(50), sl.ItemID) = CONVERT(NVARCHAR(50), img.M_Id)
        ${godownFilter}
      ${ledgerQtyInBaseSql("sl", "cv")}
      ${hasCC ? "LEFT JOIN dbo.CostCenter cc ON cc.CostCenterId = img.M_CostCenterId" : ""}
      WHERE  (img.Parent_Id IS NOT NULL OR img.M_IdentityCode = 1)
      GROUP  BY img.M_Id, img.M_Name, img.M_Group${hasActive ? ", img.M_IsActive" : ""}${hasUOM ? ", img.M_UOM" : ""}${hasCC ? ", img.M_CostCenterId, cc.Name" : ""}
      ORDER  BY img.M_Name
    `);
    res.json(result.recordset);
  } catch (err) {
    console.error("Error fetching item options:", err);
    res.status(500).json({ error: "Failed to fetch items" });
  }
});

// ── GET /stock/:itemId ────────────────────────────────────────────────────────
// Optional ?godownId=N scopes the balance to a specific godown.
router.get("/stock/:itemId", authenticateToken, async (req, res) => {
  try {
    const pool = getPool();
    const godownId = req.query.godownId
      ? parseInt(req.query.godownId, 10)
      : null;
    const stockReq = pool
      .request()
      .input("ItemID", sql.NVarChar(100), req.params.itemId);
    if (godownId) stockReq.input("GodownID", sql.Int, godownId);
    const godownFilter = godownId ? "AND sl.GodownID = @GodownID" : "";
    // In the item's own unit: stock kept in another unit is converted.
    const result = await stockReq.query(`
        SELECT
          ISNULL(SUM(CASE WHEN sl.Type='IN'  THEN sl.Qty * cv.Factor ELSE 0 END), 0) AS stockIn,
          ISNULL(SUM(CASE WHEN sl.Type='OUT' THEN sl.Qty * cv.Factor ELSE 0 END), 0) AS stockOut,
          ISNULL(SUM(CASE WHEN sl.Type='IN'  THEN sl.Qty * cv.Factor ELSE -sl.Qty * cv.Factor END), 0) AS balance
        FROM dbo.StockLedger sl
        ${ledgerQtyInBaseSql("sl", "cv")}
        WHERE CONVERT(NVARCHAR(100), sl.ItemID) = @ItemID
        ${godownFilter}
      `);
    res.json(result.recordset[0] || { stockIn: 0, stockOut: 0, balance: 0 });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── GET /next-number ──────────────────────────────────────────────────────────
router.get("/next-number", authenticateToken, async (req, res) => {
  try {
    const pool = getPool();
    const prefix = req.query.exb === "true" ? "ExB-ISS" : "ISS";
    const docTypeId = await resolveDocTypeId(pool, sql, prefix);
    const preview = await previewNextDocNumber(pool, sql, docTypeId);
    res.json(preview);
  } catch (error) {
    res.status(500).json({ error: "Failed to preview next ISS number" });
  }
});

// ── GET / ─────────────────────────────────────────────────────────────────────
router.get(
  "/",
  authenticateToken,
  cache("material-issues", 300),
  async (req, res) => {
    try {
      const pool = getPool();
      const page = Math.max(parseInt(req.query.page) || 1, 1);
      const limit = Math.min(Math.max(parseInt(req.query.limit) || 10, 1), 100);
      const search = req.query.search ? String(req.query.search).trim() : "";
      const companyId = req.query.companyId ? parseInt(req.query.companyId, 10) : null;
      const offset = (page - 1) * limit;

      const conditions = [];
      const searchParam = search ? `%${search}%` : null;

      if (search) {
        conditions.push("(mi.DocNo LIKE @search OR mi.IssueNo LIKE @search OR c.name LIKE @search OR p.name LIKE @search)");
      }
      if (companyId) {
        conditions.push("mi.CompanyId = @companyId");
      }
      if (req.projectScope) conditions.push(projectPredicate(req.projectScope, "mi.ProjectId", "").trim());
      const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";

      // Use a single request with COUNT(*) OVER() to avoid executing the same
      // Request object twice (mssql Request instances are single-use).
      const dataReq = pool.request();
      if (searchParam) dataReq.input("search", sql.NVarChar(200), searchParam);
      if (companyId) dataReq.input("companyId", sql.Int, companyId);
      dataReq.input("offset", sql.Int, offset);
      dataReq.input("limit", sql.Int, limit);

      const dataResult = await dataReq.query(`
      SELECT
        mi.IssueId, mi.IssueNo, mi.DocNo, mi.Status,
        mi.CompanyId, c.name AS CompanyName,
        mi.ProjectId, p.name AS ProjectName,
        mi.FinYearId, fy.FName AS FinYearName,
        mi.Date, mi.Reason, mi.Remarks, mi.CreatedAt,
        mi.GodownId, g.GodownName, g.GodownCode,
        mi.IssuedTo, mi.CostCenter, mi.Purpose,
        mi.BlockId, bm.BlockName, mi.FloorNo,
        (SELECT COUNT(*) FROM dbo.MaterialIssueItems mii WHERE mii.IssueId = mi.IssueId) AS ItemCount,
        (SELECT ISNULL(SUM(mii.Quantity),0) FROM dbo.MaterialIssueItems mii WHERE mii.IssueId = mi.IssueId) AS TotalQty,
        COUNT(*) OVER() AS TotalCount
      FROM dbo.MaterialIssues mi
      LEFT JOIN dbo.enterprise c  ON mi.CompanyId = c.id
      LEFT JOIN dbo.enterprise p  ON mi.ProjectId = p.id
      LEFT JOIN dbo.FinYear    fy ON mi.FinYearId = fy.FId
      LEFT JOIN dbo.Godowns    g  ON mi.GodownId  = g.GodownID
      LEFT JOIN dbo.BlockMaster bm ON bm.Id = mi.BlockId
      ${whereClause}
      ORDER BY mi.CreatedAt DESC
      OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY
    `);

      const total =
        dataResult.recordset.length > 0
          ? Number(dataResult.recordset[0].TotalCount)
          : 0;

      res.json({
        data: dataResult.recordset,
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      });
    } catch (error) {
      console.error("Error fetching material issues:", error);
      res.status(500).json({ error: "Failed to fetch material issues" });
    }
  },
);

// ── GET /:id ──────────────────────────────────────────────────────────────────
// ── Work Order tagging ─────────────────────────────────────────────────────────
// An issue can be tagged with the Work Order whose materials it is issued against, so what the work order
// listed can be compared with what is actually issued. Only approved Work Orders of the issue's own company
// and project, from which a Material Request has been raised, can be picked.
// dbo.MaterialIssues.SourceWOId / SourceWODocNo arrive with migration 547.
const hasIssueSourceWO = makeColumnProbe("dbo.MaterialIssues", "SourceWOId");
const hasMRSourceWO = makeColumnProbe("dbo.MaterialRequests", "SourceWOId");
const LIVE_MR = "mr.Status NOT IN ('Rejected', 'Cancelled')";
const DEAD_ISSUE = "('Rejected', 'Cancelled')";

// Validates a work order for the given company / project. On any problem it has already answered the
// request and returns null; on success { id, docNo }.
async function resolveSourceWO(pool, res, woId, companyId, projectId) {
  if (!(await hasIssueSourceWO(pool)) || !(await hasMRSourceWO(pool))) {
    res.status(503).json({ error: "Tagging a work order needs migration 547 — ask an administrator to run the database migrations." });
    return null;
  }
  const wo = (await pool.request().input("id", sql.Int, woId).query(`
    SELECT Id, DocumentNumber, DocNo, Status, CompanyId, ProjectId FROM dbo.WorkOrderHeader WHERE Id = @id
  `)).recordset[0];
  if (!wo) {
    res.status(404).json({ error: "Work order not found." });
    return null;
  }
  if (Number(wo.CompanyId) !== Number(companyId) || Number(wo.ProjectId) !== Number(projectId)) {
    res.status(400).json({ error: "That work order belongs to a different company or project than this issue." });
    return null;
  }
  if (wo.Status !== "Approved") {
    res.status(400).json({ error: "Only an approved work order can be tagged." });
    return null;
  }
  const mr = (await pool.request().input("id", sql.Int, woId).query(
    `SELECT TOP 1 mr.MRId FROM dbo.MaterialRequests mr WHERE mr.SourceWOId = @id AND ${LIVE_MR}`,
  )).recordset[0];
  if (!mr) {
    res.status(400).json({ error: "No Material Request has been raised from this work order yet." });
    return null;
  }
  return { id: woId, docNo: wo.DocNo || wo.DocumentNumber || `WO-${woId}` };
}

// GET /work-orders?companyId=&projectId= — the work orders that can be tagged, newest first.
router.get("/work-orders", authenticateToken, async (req, res) => {
  const companyId = parseInt(req.query.companyId, 10);
  const projectId = parseInt(req.query.projectId, 10);
  if (!Number.isFinite(companyId) || !Number.isFinite(projectId)) return res.json([]);
  try {
    const pool = getPool();
    if (!(await hasMRSourceWO(pool))) return res.json([]);
    const r = await pool
      .request()
      .input("companyId", sql.Int, companyId)
      .input("projectId", sql.Int, projectId)
      .query(`
        SELECT wh.Id AS id,
               COALESCE(wh.DocNo, wh.DocumentNumber) AS docNo,
               wh.DocumentDate AS docDate,
               ahm.LHeadName AS contractorName,
               (SELECT TOP 1 mr.DocNo FROM dbo.MaterialRequests mr
                WHERE mr.SourceWOId = wh.Id AND ${LIVE_MR} ORDER BY mr.MRId DESC) AS mrDocNo
        FROM dbo.WorkOrderHeader wh
        LEFT JOIN dbo.AccountHeadMaster ahm ON ahm.LHeadId = wh.ContractorId
        WHERE wh.Status = 'Approved'
          AND wh.CompanyId = @companyId AND wh.ProjectId = @projectId${projectPredicate(req.projectScope, "wh.ProjectId")}
          AND EXISTS (SELECT 1 FROM dbo.MaterialRequests mr WHERE mr.SourceWOId = wh.Id AND ${LIVE_MR})
        ORDER BY wh.DocumentDate DESC, wh.Id DESC
      `);
    res.json(r.recordset);
  } catch (err) {
    console.error("[material-issues] work-orders error:", err.message);
    res.status(500).json({ error: "Failed to load work orders" });
  }
});

// GET /work-order-compare/:woId?excludeIssueId= — what the work order listed vs what other issues
// tagged to it have already issued, per item + unit. (The issue being edited is left out via
// excludeIssueId, so the screen can add the lines currently in the cart itself.)
router.get("/work-order-compare/:woId", authenticateToken, async (req, res) => {
  const woId = parseInt(req.params.woId, 10);
  if (!Number.isFinite(woId)) return res.status(400).json({ error: "Invalid work order id" });
  const excludeIssueId = parseInt(req.query.excludeIssueId, 10);
  try {
    const pool = getPool();
    const wo = (await pool.request().input("id", sql.Int, woId).query(`
      SELECT Id, DocumentNumber, DocNo, CompanyId, ProjectId FROM dbo.WorkOrderHeader WHERE Id = @id
    `)).recordset[0];
    if (!wo) return res.status(404).json({ error: "Work order not found." });
    if (!assertProjectAllowed(req, res, wo.ProjectId)) return;

    const listed = (await pool.request().input("id", sql.Int, woId).query(`
      SELECT CONVERT(NVARCHAR(100), m.ItemId) AS itemId, MAX(img.M_Name) AS itemName,
             uom.UOMCode AS uomCode, MAX(uom.UOMName) AS uomName, SUM(ISNULL(m.Quantity, 0)) AS qty
      FROM dbo.WorkOrderActivityMaterials m
      JOIN dbo.WorkOrderActivities a ON a.Id = m.WorkOrderActivityId
      LEFT JOIN dbo.Item_Master_Group img ON img.M_Id = m.ItemId
      LEFT JOIN dbo.UOMMaster uom ON uom.Id = m.UOMId
      WHERE a.WorkOrderHeaderId = @id AND m.ItemId IS NOT NULL
      GROUP BY m.ItemId, uom.UOMCode
    `)).recordset;

    let issued = [];
    if (await hasIssueSourceWO(pool)) {
      const q = pool.request().input("id", sql.Int, woId);
      if (Number.isFinite(excludeIssueId)) q.input("exclude", sql.Int, excludeIssueId);
      issued = (await q.query(`
        SELECT mii.ItemId AS itemId, MAX(img.M_Name) AS itemName,
               mii.UOMCode AS uomCode, MAX(uom.UOMName) AS uomName, SUM(mii.Quantity) AS qty
        FROM dbo.MaterialIssues mi
        JOIN dbo.MaterialIssueItems mii ON mii.IssueId = mi.IssueId
        LEFT JOIN dbo.Item_Master_Group img ON CONVERT(NVARCHAR(100), img.M_Id) = mii.ItemId
        LEFT JOIN dbo.UOMMaster uom ON uom.UOMCode = mii.UOMCode
        WHERE mi.SourceWOId = @id AND mi.Status NOT IN ${DEAD_ISSUE}
          ${Number.isFinite(excludeIssueId) ? "AND mi.IssueId <> @exclude" : ""}
        GROUP BY mii.ItemId, mii.UOMCode
      `)).recordset;
    }

    const rows = new Map();
    const keyOf = (r) => `${String(r.itemId).toLowerCase()}|${r.uomCode || ""}`;
    for (const r of listed) {
      rows.set(keyOf(r), { itemId: r.itemId, itemName: r.itemName, uomCode: r.uomCode, uomName: r.uomName, woQty: Number(r.qty) || 0, issuedQty: 0 });
    }
    for (const r of issued) {
      const k = keyOf(r);
      const row = rows.get(k) || { itemId: r.itemId, itemName: r.itemName, uomCode: r.uomCode, uomName: r.uomName, woQty: 0, issuedQty: 0 };
      row.issuedQty += Number(r.qty) || 0;
      rows.set(k, row);
    }
    res.json({
      woId,
      docNo: wo.DocNo || wo.DocumentNumber,
      items: [...rows.values()].sort((a, b) => String(a.itemName || "").localeCompare(String(b.itemName || ""))),
    });
  } catch (err) {
    console.error("[material-issues] work-order-compare error:", err.message);
    res.status(500).json({ error: "Failed to compare with the work order" });
  }
});

router.get("/:id", authenticateToken, async (req, res) => {
  try {
    const pool = getPool();
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ error: "Invalid id" });

    // Check for optional columns that may not be migrated yet
    const colCheckReq = pool.request();
    const colCheck = await colCheckReq.query(`
      SELECT name FROM sys.columns
      WHERE object_id = OBJECT_ID('dbo.MaterialIssues')
        AND name IN ('IssuedTo','CostCenter','Purpose','BlockId','FloorNo','SourceWOId','SourceWODocNo')
    `);
    const extraCols = colCheck.recordset.map((r) => r.name);
    const issuedToCol   = extraCols.includes("IssuedTo")   ? "mi.IssuedTo,"   : "NULL AS IssuedTo,";
    const costCenterCol = extraCols.includes("CostCenter")  ? "mi.CostCenter," : "NULL AS CostCenter,";
    const purposeCol    = extraCols.includes("Purpose")     ? "mi.Purpose,"    : "NULL AS Purpose,";
    const blockIdCol    = extraCols.includes("BlockId")     ? "mi.BlockId,"    : "NULL AS BlockId,";
    const floorNoCol    = extraCols.includes("FloorNo")     ? "mi.FloorNo,"    : "NULL AS FloorNo,";
    const sourceWOCol = extraCols.includes("SourceWOId") && extraCols.includes("SourceWODocNo")
      ? "mi.SourceWOId, mi.SourceWODocNo,"
      : "NULL AS SourceWOId, NULL AS SourceWODocNo,";
    const blockJoin = extraCols.includes("BlockId")
      ? "LEFT JOIN dbo.BlockMaster bm ON bm.Id = mi.BlockId"
      : "";
    const blockNameCol = extraCols.includes("BlockId") ? "bm.BlockName," : "NULL AS BlockName,";

    const headerResult = await pool.request().input("id", sql.Int, id).query(`
      SELECT
        mi.IssueId, mi.IssueNo, mi.DocNo, mi.DocTypeId, mi.DocYear, mi.DocSerial,
        mi.ParentDocNo, mi.RootExBDocNo,
        mi.CompanyId, mi.ProjectId, mi.FinYearId,
        mi.Date, mi.Reason, mi.Remarks, mi.Status,
        mi.GodownId, mi.CreatedBy, mi.CreatedAt, mi.UpdatedAt,
        mi.ItemId, mi.Quantity,
        ${issuedToCol}
        ${costCenterCol}
        ${purposeCol}
        ${blockIdCol}
        ${floorNoCol}
        ${sourceWOCol}
        ${blockNameCol}
        c.name   AS CompanyName,
        p.name   AS ProjectName,
        fy.FName AS FinYearName,
        g.GodownName, g.GodownCode,
        cu.name  AS CreatedByName
      FROM dbo.MaterialIssues mi
      LEFT JOIN dbo.users      cu ON cu.id = mi.CreatedBy
      LEFT JOIN dbo.enterprise c  ON mi.CompanyId = c.id
      LEFT JOIN dbo.enterprise p  ON mi.ProjectId = p.id
      LEFT JOIN dbo.FinYear    fy ON mi.FinYearId = fy.FId
      LEFT JOIN dbo.Godowns    g  ON mi.GodownId  = g.GodownID
      ${blockJoin}
      WHERE mi.IssueId = @id
    `);

    if (headerResult.recordset.length === 0)
      return res.status(404).json({ error: "Issue not found" });

    // Scope CurrentBalance to the godown this issue was raised against.
    // Without the GodownID filter we'd sum across all godowns and show the
    // wrong balance in the detail view.
    const issueGodownId = headerResult.recordset[0]?.GodownId ?? null;
    const itemsReq = pool.request().input("id", sql.Int, id);
    if (issueGodownId) itemsReq.input("GodownID", sql.Int, issueGodownId);
    const godownJoin = issueGodownId ? "AND sl.GodownID = @GodownID" : "";
    const itemsResult = await itemsReq.query(`
      SELECT
        mii.IssueItemId, mii.ItemId, mii.UOMCode, mii.Quantity, mii.Remarks,
        mii.CostCenterId, cc.Name AS CostCenterName,
        img.M_Name AS ItemName, img.M_Group AS ItemGroup,
        uom.UOMName, uom.Symbol AS UOMSymbol,
        ISNULL(SUM(CASE WHEN sl.Type='IN'  THEN sl.Qty * cv.Factor ELSE 0 END),0)
      - ISNULL(SUM(CASE WHEN sl.Type='OUT' THEN sl.Qty * cv.Factor ELSE 0 END),0)
        AS CurrentBalance
      FROM dbo.MaterialIssueItems mii
      LEFT JOIN dbo.Item_Master_Group img
        ON CONVERT(NVARCHAR(100), img.M_Id) = mii.ItemId
      LEFT JOIN dbo.UOMMaster uom ON uom.UOMCode = mii.UOMCode
      LEFT JOIN dbo.CostCenter cc ON cc.CostCenterId = mii.CostCenterId
      LEFT JOIN dbo.StockLedger sl
        ON CONVERT(NVARCHAR(100), sl.ItemID) = mii.ItemId
        ${godownJoin}
      ${ledgerQtyInBaseSql("sl", "cv")}
      WHERE mii.IssueId = @id
      GROUP BY mii.IssueItemId, mii.ItemId, mii.UOMCode, mii.Quantity, mii.Remarks,
               mii.CostCenterId, cc.Name, img.M_Name, img.M_Group, uom.UOMName, uom.Symbol
    `);

    // CurrentBalance came out in each item's base unit; show it in the line's own unit.
    const conv = await loadUomConverter(pool);
    const bases = await itemBaseUoms(pool, itemsResult.recordset.map((r) => r.ItemId));
    const items = itemsResult.recordset.map((r) => {
      const base = bases.get(String(r.ItemId).toUpperCase());
      const f = base && r.UOMCode ? conv.factor(r.ItemId, base, r.UOMCode, base) : 1;
      return f == null || f === 1 ? r : { ...r, CurrentBalance: roundQty(Number(r.CurrentBalance || 0) * f) };
    });
    res.json({ ...headerResult.recordset[0], items });
  } catch (error) {
    res.status(500).json({ error: "Failed to fetch issue" });
  }
});

// ── POST / ────────────────────────────────────────────────────────────────────
router.post("/", authenticateToken, requirePageRight("material-issues", "create"), async (req, res) => {
  try {
    const pool = getPool();
    if (!assertProjectAllowed(req, res, req.body?.ProjectId)) return;
    const {
      CompanyId,
      ProjectId,
      FinYearId = null,
      Date: IssueDate,
      Reason,
      Remarks,
      items = [],
      ParentDocNo = null,
      RootExBDocNo = null,
      IssuedTo = null,
      CostCenter = null,
      Purpose = null,
      GodownId = null,
      BlockId = null,
      FloorNo = null,
      DocTypeId: clientDocTypeId = null,
      SourceWOId = null,
    } = req.body;

    // CompanyId, ProjectId, Date and Reason are NOT NULL columns with no
    // fallback default below — omitting any of them used to reach the
    // INSERT and crash with an unhandled SQL error (caught by the generic
    // catch block as an opaque 500 "Failed to create material issue")
    // instead of a clean, specific validation message. Same bug class found
    // and fixed in purchaseOrders.js, expenseBooking.js, and workOrder.js.
    if (!CompanyId) {
      return res.status(400).json({ error: "CompanyId is required." });
    }
    if (!ProjectId) {
      return res.status(400).json({ error: "ProjectId is required." });
    }
    if (!IssueDate) {
      return res.status(400).json({ error: "Date is required." });
    }
    if (!Reason) {
      return res.status(400).json({ error: "Reason is required." });
    }

    if (!Array.isArray(items) || items.length === 0)
      return res.status(400).json({ error: "Add at least one item." });

    for (const it of items) {
      if (!it.ItemId || !it.Quantity || Number(it.Quantity) <= 0)
        return res
          .status(400)
          .json({ error: "Each item must have ItemId and Quantity > 0" });
    }

    // The JWT payload's field is `userId` (see users.js's login route),
    // not `id` — this read the wrong field and stored NULL for CreatedBy
    // on every Material Issue created before this fix (confirmed: 23/23
    // production rows). Lines 1175/1200 in this same file already use the
    // correct `req.user?.userId ?? req.user?.id` pattern.
    const userId = req.user?.userId ?? req.user?.id ?? null;
    const issuedBy = req.user?.email || null;

    // Optional work-order tag (checked against this issue's own company / project).
    let sourceWO = null;
    if (SourceWOId != null && SourceWOId !== "") {
      const woId = parseInt(SourceWOId, 10);
      if (!Number.isFinite(woId)) return res.status(400).json({ error: "Invalid SourceWOId" });
      sourceWO = await resolveSourceWO(pool, res, woId, CompanyId, ProjectId);
      if (!sourceWO) return;
    }

    // Resolve the godown: use the one sent from the client, else fall back to main godown
    const resolvedGodownId = GodownId
      ? parseInt(GodownId, 10)
      : await resolveMainGodownId(pool);

    const docTypeId = clientDocTypeId
      ? parseInt(clientDocTypeId, 10)
      : await resolveIssueDocTypeId(pool, RootExBDocNo);
    const docNo = await lockNextDocNumber(pool, sql, {
      docTypeId,
      tableName: "MaterialIssues",
      docNoColumn: "DocNo",
      issuedBy,
      parentDocNo: ParentDocNo,
      rootExBDocNo: RootExBDocNo,
    });

    const parts = docNo.split("-");
    const docYear = parseInt(parts[parts.length - 2], 10) || null;
    const docSerial = parseInt(parts[parts.length - 1], 10) || null;

    // All writes (header + per-item rows + stock-ledger OUT rows) must be one
    // atomic unit: a failure partway through the item loop otherwise leaves a
    // header with only some of its stock movements posted, corrupting the
    // ledger balance for those items.
    const tx = new sql.Transaction(pool);
    await tx.begin();
    let newRecord;
    let issueId;
    try {
      // Enforce stock availability before issuing — an issue must not drive
      // ledger stock negative. Quantities are aggregated per item so repeated
      // lines for the same item are checked against a single balance. Read
      // inside the transaction so it's consistent with the OUT rows written
      // below. (Note: this closes the gross case — issuing more than exists —
      // but two truly-simultaneous issues could still race; a per-item lock
      // would be needed to close that, matching the sale-order limitation.)
      // Lines in different units of one item (a bag here, CFT there) are put in the item's base unit before they are
      // added up and compared with the stock, which is in that unit too.
      const conv = await loadUomConverter(pool);
      const bases = await itemBaseUoms(pool, items.map((it) => it.ItemId));
      const requestedByItem = new Map();
      for (const it of items) {
        const key = String(it.ItemId);
        const base = bases.get(key.toUpperCase());
        const f = base && it.UOMCode ? conv.factor(key, it.UOMCode, base, base) : 1;
        requestedByItem.set(
          key,
          roundQty((requestedByItem.get(key) || 0) + Number(it.Quantity) * (f ?? 1)),
        );
      }
      for (const [checkItemId, requestedQty] of requestedByItem) {
        const availRes = await tx
          .request()
          .input("itemId", sql.NVarChar(100), checkItemId)
          .input("godownId", sql.Int, resolvedGodownId).query(`
            SELECT ISNULL(SUM(CASE WHEN sl.Type='IN' THEN sl.Qty * cv.Factor ELSE -sl.Qty * cv.Factor END), 0) AS Available
            FROM dbo.StockLedger sl
            ${ledgerQtyInBaseSql("sl", "cv")}
            WHERE CONVERT(NVARCHAR(100), sl.ItemID) = @itemId AND sl.GodownID = @godownId
          `);
        const available = roundQty(Number(availRes.recordset[0].Available || 0));
        if (available < requestedQty) {
          const err = new Error(
            `Insufficient stock for item ${checkItemId} in this godown: available ${available}, requested ${requestedQty}.`,
          );
          err.statusCode = 400;
          throw err;
        }
      }

      const headerReq = tx.request();
      headerReq.input("IssueNo", sql.VarChar(100), docNo);
      headerReq.input("DocNo", sql.NVarChar(100), docNo);
      headerReq.input("DocTypeId", sql.Int, docTypeId);
      headerReq.input("DocYear", sql.SmallInt, docYear);
      headerReq.input("DocSerial", sql.Int, docSerial);
      headerReq.input("ParentDocNo", sql.NVarChar(100), ParentDocNo);
      headerReq.input("RootExBDocNo", sql.NVarChar(100), RootExBDocNo);
      headerReq.input("CompanyId", sql.Int, CompanyId);
      headerReq.input("ProjectId", sql.Int, ProjectId);
      headerReq.input("FinYearId", sql.Int, FinYearId || null);
      headerReq.input("Date", sql.Date, IssueDate);
      headerReq.input("Reason", sql.NVarChar(sql.MAX), Reason);
      headerReq.input("Remarks", sql.NVarChar(sql.MAX), Remarks || null);
      headerReq.input("CreatedBy", sql.Int, userId);
      headerReq.input("GodownId", sql.Int, resolvedGodownId);
      headerReq.input("IssuedTo", sql.NVarChar(200), IssuedTo || null);
      headerReq.input("CostCenter", sql.NVarChar(200), CostCenter || null);
      headerReq.input("Purpose", sql.NVarChar(500), Purpose || null);
      headerReq.input("BlockId", sql.Int, BlockId ? parseInt(BlockId, 10) : null);
      headerReq.input("FloorNo", sql.Int, FloorNo != null && FloorNo !== "" ? parseInt(FloorNo, 10) : null);
      // Legacy NOT NULL columns — populate from first item
      headerReq.input("ItemId", sql.NVarChar(100), String(items[0].ItemId));
      headerReq.input(
        "Quantity",
        sql.Decimal(18, 2),
        parseFloat(items[0].Quantity) || 0,
      );

      const headerResult = await headerReq.query(`
        INSERT INTO dbo.MaterialIssues
          (IssueNo, DocNo, DocTypeId, DocYear, DocSerial,
           ParentDocNo, RootExBDocNo,
           CompanyId, ProjectId, FinYearId, Date,
           Reason, Remarks, CreatedBy,
           GodownId, IssuedTo, CostCenter, Purpose, BlockId, FloorNo, ItemId, Quantity)
        OUTPUT INSERTED.*
        VALUES
          (@IssueNo, @DocNo, @DocTypeId, @DocYear, @DocSerial,
           @ParentDocNo, @RootExBDocNo,
           @CompanyId, @ProjectId, @FinYearId, @Date,
           @Reason, @Remarks, @CreatedBy,
           @GodownId, @IssuedTo, @CostCenter, @Purpose, @BlockId, @FloorNo, @ItemId, @Quantity)
      `);

      newRecord = headerResult.recordset[0];
      issueId = newRecord.IssueId;

      if (sourceWO) {
        await tx
          .request()
          .input("IssueId", sql.Int, issueId)
          .input("woId", sql.Int, sourceWO.id)
          .input("woNo", sql.NVarChar(100), sourceWO.docNo)
          .query("UPDATE dbo.MaterialIssues SET SourceWOId = @woId, SourceWODocNo = @woNo WHERE IssueId = @IssueId");
        newRecord = { ...newRecord, SourceWOId: sourceWO.id, SourceWODocNo: sourceWO.docNo };
      }

      for (const it of items) {
        const qty = Number(it.Quantity);
        const itemId = String(it.ItemId);
        const uomCode = it.UOMCode || null;

        await tx
          .request()
          .input("IssueId", sql.Int, issueId)
          .input("ItemId", sql.NVarChar(100), itemId)
          .input("UOMCode", sql.NVarChar(20), uomCode)
          .input("Quantity", sql.Decimal(18, 2), qty)
          .input("Remarks", sql.NVarChar(sql.MAX), it.Remarks || null)
          .input("CostCenterId", sql.Int, Number.isFinite(parseInt(it.CostCenterId, 10)) ? parseInt(it.CostCenterId, 10) : null).query(`
          INSERT INTO dbo.MaterialIssueItems (IssueId, ItemId, UOMCode, Quantity, Remarks, CostCenterId)
          VALUES (@IssueId, @ItemId, @UOMCode, @Quantity, @Remarks, @CostCenterId)
        `);

        await tx
          .request()
          .input("ItemID", sql.NVarChar(50), itemId)
          .input("Qty", sql.Decimal(18, 2), qty)
          .input("UOM", sql.NVarChar(20), uomCode)
          .input("Type", sql.NVarChar(10), "OUT")
          .input("RefType", sql.NVarChar(20), "ISS")
          .input("RefID", sql.Int, issueId)
          .input("DocNo", sql.NVarChar(100), docNo)
          .input("GodownID", sql.Int, resolvedGodownId).query(`
          INSERT INTO dbo.StockLedger (ItemID, Qty, UOM, Type, RefType, RefID, DocNo, GodownID, CreatedDate)
          VALUES (@ItemID, @Qty, @UOM, @Type, @RefType, @RefID, @DocNo, @GodownID, GETDATE())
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

    await backPatchRecordId(pool, sql, docNo, "MaterialIssues", issueId);
    await bumpCacheVersion("material-issues");
    await bumpCacheVersion("stock-ledger");

    // Auto-submit: transition → Pending immediately after creation.
    try {
      await transition(
        "material-issues",
        issueId,
        "Pending",
        req.user?.email,
        req.user?.role,
      );
    } catch (submitErr) {
      console.warn(
        "Material Issue auto-submit failed (non-fatal):",
        submitErr.message,
      );
    }

    res.status(201).json({ ...newRecord, items, status: "Pending" });
  } catch (error) {
    // Client-side errors (e.g. insufficient stock) carry a statusCode and a
    // user-facing message; surface those instead of a generic 500.
    if (error.statusCode === 400) {
      return res.status(400).json({ error: error.message });
    }
    console.error("Error creating material issue:", error);
    res.status(500).json({ error: "Failed to create material issue" });
  }
});

// ── PUT /:id ──────────────────────────────────────────────────────────────────
router.put("/:id", authenticateToken, requirePageRight("material-issues", "edit"), async (req, res) => {
  try {
    const pool = getPool();
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ error: "Invalid id" });
    if (!assertProjectAllowed(req, res, req.body?.ProjectId)) return;
    const {
      CompanyId,
      ProjectId,
      FinYearId = null,
      Date: IssueDate,
      Reason,
      Remarks,
      items = [],
      GodownId = null,
      IssuedTo = null,
      CostCenter = null,
      Purpose = null,
      BlockId = null,
      FloorNo = null,
      SourceWOId = null,
    } = req.body;

    // Same NOT NULL columns as POST / — this UPDATE overwrites them
    // unconditionally (not a COALESCE-style partial update), so omitting
    // any of them here would null out the existing value and crash the
    // same way the create path did before the fix above.
    if (!CompanyId) {
      return res.status(400).json({ error: "CompanyId is required." });
    }
    if (!ProjectId) {
      return res.status(400).json({ error: "ProjectId is required." });
    }
    if (!IssueDate) {
      return res.status(400).json({ error: "Date is required." });
    }
    if (!Reason) {
      return res.status(400).json({ error: "Reason is required." });
    }

    if (!Array.isArray(items) || items.length === 0)
      return res.status(400).json({ error: "Add at least one item." });

    const existing = await pool
      .request()
      .input("id", sql.Int, id)
      .query("SELECT DocNo, Status FROM dbo.MaterialIssues WHERE IssueId = @id");
    if (existing.recordset.length === 0)
      return res.status(404).json({ error: "Issue not found" });

    const { DocNo: docNo, Status: currentStatus } = existing.recordset[0];
    if (!["Draft", "Pending", "Rejected", "Approved"].includes(currentStatus)) {
      return res.status(400).json({
        error: `Cannot edit an issue with status "${currentStatus}". Only Draft, Pending, Rejected, or Approved issues can be edited.`,
      });
    }
    const wasApproved = currentStatus === "Approved";
    const wasRejected = currentStatus === "Rejected";
    // Editing a Pending issue (possibly already partially approved) must
    // restart its approval cycle in place — see materialRequests.js's
    // identical wasPending handling for the full reasoning; can't reuse
    // transition("Pending") here either, since it only accepts Draft/
    // Rejected as the FROM status.
    const wasPending = currentStatus === "Pending";
    const beforeSnapshot = wasApproved
      ? await snapshotRow(pool, "dbo.MaterialIssues", "IssueId", id)
      : null;

    const resolvedGodownId = GodownId
      ? parseInt(GodownId, 10)
      : await resolveMainGodownId(pool);

    // Work-order tag: set, changed or cleared with the rest of the form (checked against this issue's
    // company / project). Before migration 547 an issue simply has no tag to clear.
    let sourceWO = null;
    const woTagColumn = await hasIssueSourceWO(pool);
    if (SourceWOId != null && SourceWOId !== "") {
      const woId = parseInt(SourceWOId, 10);
      if (!Number.isFinite(woId)) return res.status(400).json({ error: "Invalid SourceWOId" });
      sourceWO = await resolveSourceWO(pool, res, woId, CompanyId, ProjectId);
      if (!sourceWO) return;
    }

    const tx = new sql.Transaction(pool);
    await tx.begin();
    try {
      if (woTagColumn) {
        await tx
          .request()
          .input("Id", sql.Int, id)
          .input("woId", sql.Int, sourceWO ? sourceWO.id : null)
          .input("woNo", sql.NVarChar(100), sourceWO ? sourceWO.docNo : null)
          .query("UPDATE dbo.MaterialIssues SET SourceWOId = @woId, SourceWODocNo = @woNo WHERE IssueId = @Id");
      }
      await tx
        .request()
        .input("Id", sql.Int, id)
        .input("CompanyId", sql.Int, CompanyId)
        .input("ProjectId", sql.Int, ProjectId)
        .input("FinYearId", sql.Int, FinYearId || null)
        .input("Date", sql.Date, IssueDate)
        .input("Reason", sql.NVarChar(sql.MAX), Reason)
        .input("Remarks", sql.NVarChar(sql.MAX), Remarks || null)
        .input("GodownId", sql.Int, resolvedGodownId)
        .input("IssuedTo", sql.NVarChar(200), IssuedTo || null)
        .input("CostCenter", sql.NVarChar(200), CostCenter || null)
        .input("Purpose", sql.NVarChar(500), Purpose || null)
        .input("BlockId", sql.Int, BlockId ? parseInt(BlockId, 10) : null)
        .input("FloorNo", sql.Int, FloorNo != null && FloorNo !== "" ? parseInt(FloorNo, 10) : null).query(`
          UPDATE dbo.MaterialIssues
          SET ${wasApproved ? "Status='Pending'," : ""}
              CompanyId=@CompanyId, ProjectId=@ProjectId, FinYearId=@FinYearId,
              Date=@Date, Reason=@Reason, Remarks=@Remarks, UpdatedAt=GETDATE(),
              GodownId=@GodownId,
              IssuedTo=@IssuedTo, CostCenter=@CostCenter, Purpose=@Purpose,
              BlockId=@BlockId, FloorNo=@FloorNo
          WHERE IssueId=@Id
        `);

      await tx
        .request()
        .input("Id", sql.Int, id)
        .query("DELETE FROM dbo.MaterialIssueItems WHERE IssueId = @Id");
      await tx
        .request()
        .input("Id", sql.Int, id)
        .query("DELETE FROM dbo.StockLedger WHERE RefType='ISS' AND RefID=@Id");

      for (const it of items) {
        const qty = Number(it.Quantity);
        const itemId = String(it.ItemId);
        const uomCode = it.UOMCode || null;

        await tx
          .request()
          .input("IssueId", sql.Int, id)
          .input("ItemId", sql.NVarChar(100), itemId)
          .input("UOMCode", sql.NVarChar(20), uomCode)
          .input("Quantity", sql.Decimal(18, 2), qty)
          .input("Remarks", sql.NVarChar(sql.MAX), it.Remarks || null)
          .input("CostCenterId", sql.Int, Number.isFinite(parseInt(it.CostCenterId, 10)) ? parseInt(it.CostCenterId, 10) : null).query(`
            INSERT INTO dbo.MaterialIssueItems (IssueId, ItemId, UOMCode, Quantity, Remarks, CostCenterId)
            VALUES (@IssueId, @ItemId, @UOMCode, @Quantity, @Remarks, @CostCenterId)
          `);

        await tx
          .request()
          .input("ItemID", sql.NVarChar(50), itemId)
          .input("Qty", sql.Decimal(18, 2), qty)
          .input("UOM", sql.NVarChar(20), uomCode)
          .input("Type", sql.NVarChar(10), "OUT")
          .input("RefType", sql.NVarChar(20), "ISS")
          .input("RefID", sql.Int, id)
          .input("DocNo", sql.NVarChar(100), docNo)
          .input("GodownID", sql.Int, resolvedGodownId).query(`
            INSERT INTO dbo.StockLedger (ItemID, Qty, UOM, Type, RefType, RefID, DocNo, GodownID, CreatedDate)
            VALUES (@ItemID, @Qty, @UOM, @Type, @RefType, @RefID, @DocNo, @GodownID, GETDATE())
          `);
      }

      await tx.commit();
    } catch (txErr) {
      await tx.rollback();
      throw txErr;
    }

    await bumpCacheVersion("material-issues");
    await bumpCacheVersion("stock-ledger");

    if (wasApproved && beforeSnapshot) {
      try {
        const afterSnapshot = await snapshotRow(pool, "dbo.MaterialIssues", "IssueId", id);
        await recordAmendment({
          refDocType: "material-issue",
          refDocId: id,
          refDocNo: afterSnapshot?.DocNo || beforeSnapshot.DocNo,
          projectName: null,
          companyName: null,
          changedBy: req.user?.email || req.user?.name || null,
          before: beforeSnapshot,
          after: afterSnapshot,
        });
      } catch (logErr) {
        console.error("Amendment log error (material-issue):", logErr.message);
      }
    }

    // A corrected, previously-Rejected issue goes straight back into the
    // approval queue on save — no separate "Submit" click. transition()'s
    // Pending branch writes a fresh Level=0 marker, which restarts approval
    // at level 1 regardless of what was approved before the rejection (see
    // approvalService.js's currentCycleCutoffSql).
    let resubmitted = false;
    if (wasRejected) {
      try {
        await transition("material-issues", id, "Pending", req.user?.email || req.user?.name, req.user?.role);
        resubmitted = true;
      } catch (resubmitErr) {
        console.error("[material-issues] auto-resubmit after edit failed:", resubmitErr.message);
        return res.status(207).json({
          message: "Issue updated, but could not be re-submitted for approval — submit it manually.",
          resubmitError: resubmitErr.message,
        });
      }
    }

    if (wasPending) {
      try {
        await writeAuditLog("MaterialIssues", id, 0, req.user?.role, req.user?.email || req.user?.name, "Pending", null);
      } catch (resetErr) {
        console.error("[material-issues] approval-cycle reset after edit failed:", resetErr.message);
      }
    }

    res.json({
      message: wasApproved
        ? "Issue updated — sent back for approval"
        : wasPending
          ? "Issue updated — approval restarted from level 1"
          : resubmitted
            ? "Issue updated and re-submitted for approval"
            : "Issue updated successfully",
      reopenedForApproval: wasApproved,
      resubmitted,
    });
  } catch (error) {
    console.error("Error updating material issue:", error);
    res.status(500).json({ error: "Failed to update material issue" });
  }
});

// ── DELETE /:id ───────────────────────────────────────────────────────────────
router.delete("/:id", authenticateToken, requirePageRight("material-issues", "delete"), async (req, res) => {
  try {
    const pool = getPool();
    const id = parseInt(req.params.id, 10);

    // Bug 6a — guard against NaN id (e.g. non-numeric route segment)
    if (isNaN(id)) return res.status(400).json({ error: "Invalid id" });

    // Draft, Rejected and Pending issues may be deleted. Approved issues stay:
    // they are final. The issue's OUT rows in the stock ledger are removed in the
    // same transaction, so the issued quantity goes back into the godown's stock.
    const existing = await pool
      .request()
      .input("id", sql.Int, id)
      .query("SELECT Status, DocNo FROM dbo.MaterialIssues WHERE IssueId = @id");

    if (existing.recordset.length === 0)
      return res.status(404).json({ error: "Issue not found" });

    const { Status, DocNo } = existing.recordset[0];
    if (!["Draft", "Rejected", "Pending"].includes(Status))
      return res.status(409).json({
        error: `Cannot delete an issue with status "${Status}". Only Draft, Pending or Rejected issues can be deleted.`,
      });

    const tx = new sql.Transaction(pool);
    await tx.begin();
    try {
      if (Status === "Pending") {
        // Keep a trail: the approval chain is closed by this deletion.
        await writeAuditLog(
          "MaterialIssues", id, 0, req.user?.role, req.user?.email || req.user?.name,
          "Deleted", `Deleted while pending${DocNo ? ` (${DocNo})` : ""}; issued stock returned`,
          tx, req.user?.userId ?? req.user?.id ?? null,
        );
      }
      await new sql.Request(tx)
        .input("id", sql.Int, id)
        .query("DELETE FROM dbo.StockLedger WHERE RefType='ISS' AND RefID=@id");
      await new sql.Request(tx)
        .input("id", sql.Int, id)
        .query("DELETE FROM dbo.MaterialIssues WHERE IssueId = @id");
      await tx.commit();
    } catch (e) {
      await tx.rollback().catch(() => {});
      throw e;
    }
    await bumpCacheVersion("material-issues");
    await bumpCacheVersion("stock-ledger");
    res.json({ message: "Issue deleted successfully" });
  } catch (error) {
    res.status(500).json({ error: "Failed to delete issue" });
  }
});

// ── GET /reference-list/grn ───────────────────────────────────────────────────
router.get("/reference-list/grn", authenticateToken, async (req, res) => {
  try {
    const pool = getPool();
    const result = await pool.request().query(`
      SELECT TOP 100
        grn.GRNID AS id,
        COALESCE(grn.DocNo, grn.GRNNo) AS docNo
      FROM dbo.GoodsReceiptNotes grn
      LEFT JOIN dbo.PurchaseOrders grnpo ON grnpo.PurchaseOrderID = grn.POID
      WHERE 1=1${projectPredicate(req.projectScope, "grnpo.ProjectId")}
      ORDER BY grn.CreatedDate DESC
    `);
    res.json(result.recordset);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── GET /reference-list/mr ────────────────────────────────────────────────────
router.get("/reference-list/mr", authenticateToken, async (req, res) => {
  try {
    const pool = getPool();
    const result = await pool.request().query(`
      SELECT TOP 100
        mr.MRId  AS id,
        mr.DocNo AS docNo,
        mr.Status
      FROM dbo.MaterialRequests mr
      WHERE 1=1${projectPredicate(req.projectScope, "mr.ProjectId")}
      ORDER BY mr.CreatedAt DESC
    `);
    res.json(result.recordset);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── GET /prefill/:type/:id ────────────────────────────────────────────────────
// Returns items pre-filled from a GRN, MR, or Work Done record.
// :id can be a numeric DB id OR a doc number string (e.g. GRN-2026-00004)
router.get("/prefill/:type/:id", authenticateToken, async (req, res) => {
  // Sources (GRN / MR / Work Done) each resolve their own project; refuse the
  // response if it belongs outside the user's scope.
  if (req.projectScope) {
    const send = res.json.bind(res);
    res.json = (body) => {
      if (body && body.projectId != null && !projectAllowed(req.projectScope, body.projectId)) {
        res.status(403);
        return send({ error: "You don't have access to this project." });
      }
      return send(body);
    };
  }
  try {
    const pool = getPool();
    const type = (req.params.type || "").toUpperCase();
    const raw = (req.params.id || "").trim();
    if (!raw) return res.status(400).json({ error: "Invalid source id" });

    const numericId = parseInt(raw, 10);
    const byDocNo = !Number.isFinite(numericId) || numericId <= 0;

    if (type === "GRN") {
      // GRN items are stored as JSON in the GRNItems column on GoodsReceiptNotes
      // CompanyId/ProjectId come from the linked PurchaseOrder
      const hdrReq = pool.request();
      let hdrWhere;
      if (byDocNo) {
        hdrReq.input("docNo", sql.NVarChar(100), raw);
        hdrWhere = "(grn.GRNNo = @docNo OR grn.DocNo = @docNo)";
      } else {
        hdrReq.input("id", sql.Int, numericId);
        hdrWhere = "grn.GRNID = @id";
      }

      const hdr = await hdrReq.query(`
        SELECT grn.GRNID, grn.GRNNo, grn.DocNo, grn.GRNItems, grn.GRNDate,
               p.CompanyId, p.ProjectId,
               -- Resolve the FinYearId from the GRN date via the FinYear table
               (SELECT TOP 1 fy.FId
                FROM dbo.FinYear fy
                WHERE grn.GRNDate >= fy.FStartDate
                  AND grn.GRNDate <= fy.FEndDate) AS FinYearId
        FROM   dbo.GoodsReceiptNotes grn
        LEFT JOIN dbo.PurchaseOrders p ON grn.POID = p.PurchaseOrderID
        WHERE  ${hdrWhere}
      `);
      if (!hdr.recordset.length)
        return res.status(404).json({ error: "GRN not found" });

      const h = hdr.recordset[0];

      // Parse GRNItems JSON column
      let rawItems = [];
      try {
        rawItems =
          typeof h.GRNItems === "string"
            ? JSON.parse(h.GRNItems)
            : h.GRNItems || [];
      } catch {
        rawItems = [];
      }

      // GRN JSON items are stored camelCase: { itemId, itemName, receivedQty, uom }
      // Support both camelCase (current app) and PascalCase (legacy) field names
      const items = await Promise.all(
        rawItems
          .filter((it) => {
            const qty = Number(
              it.receivedQty ??
                it.acceptedQty ??
                it.AcceptedQty ??
                it.ReceivedQty ??
                it.Quantity ??
                it.quantity ??
                0,
            );
            return qty > 0;
          })
          .map(async (it) => {
            const itemId = String(
              it.itemId ?? it.ItemCode ?? it.ItemId ?? it.M_Id ?? "",
            );
            const qty = Number(
              it.receivedQty ??
                it.acceptedQty ??
                it.AcceptedQty ??
                it.ReceivedQty ??
                it.Quantity ??
                it.quantity ??
                0,
            );
            const grnUOM = it.uom || it.UOM || it.UOMCode || "";

            let availableStock = 0;
            let resolvedName =
              it.itemName || it.ItemName || it.M_Name || it.Description || "";
            let resolvedUOM = grnUOM;

            if (itemId) {
              try {
                // Enrich: item name, stock balance, and UOMCode resolution.
                // GRN JSON stores uom as the display name (e.g. "Bag"), NOT the UOMCode.
                // We resolve: first try matching UOMMaster by UOMName, then by UOMCode,
                // then fall back to StockLedger's UOM column.
                const enrichRes = await pool
                  .request()
                  .input("itemId", sql.NVarChar(100), itemId)
                  .input("grnUOMRaw", sql.NVarChar(50), grnUOM || "").query(`
                    SELECT
                      img.M_Name,
                      -- Prefer UOMCode matched by UOMName (GRN stores display name)
                      COALESCE(
                        (SELECT TOP 1 u.UOMCode FROM dbo.UOMMaster u
                         WHERE u.UOMName = @grnUOMRaw AND @grnUOMRaw <> ''),
                        (SELECT TOP 1 u.UOMCode FROM dbo.UOMMaster u
                         WHERE u.UOMCode = @grnUOMRaw AND @grnUOMRaw <> ''),
                        MAX(sl.UOM),
                        NULL
                      ) AS ResolvedUOMCode,
                      ISNULL(SUM(CASE WHEN sl.Type='IN'  THEN sl.Qty ELSE 0 END),0)
                    - ISNULL(SUM(CASE WHEN sl.Type='OUT' THEN sl.Qty ELSE 0 END),0)
                      AS AvailableStock
                    FROM dbo.Item_Master_Group img
                    LEFT JOIN dbo.StockLedger sl
                      ON CONVERT(NVARCHAR(100), sl.ItemID) = CONVERT(NVARCHAR(100), img.M_Id)
                    WHERE CONVERT(NVARCHAR(100), img.M_Id) = @itemId
                    GROUP BY img.M_Name
                  `);
                if (enrichRes.recordset.length > 0) {
                  const row = enrichRes.recordset[0];
                  if (!resolvedName) resolvedName = row.M_Name || "";
                  resolvedUOM = row.ResolvedUOMCode || resolvedUOM || "";
                  availableStock = Number(row.AvailableStock ?? 0);
                }
              } catch {
                /* leave defaults */
              }
            }
            return {
              ItemId: itemId,
              ItemName: resolvedName,
              UOMCode: resolvedUOM,
              Quantity: String(qty),
              AvailableStock: availableStock,
            };
          }),
      );

      return res.json({
        referenceType: "GRN",
        referenceId: h.GRNID,
        referenceDocNo: h.DocNo || h.GRNNo,
        companyId: h.CompanyId,
        projectId: h.ProjectId,
        finYearId: h.FinYearId || null, // derived from GRN date matched against FinYear table
        items,
      });
    }

    if (type === "MR") {
      const mrReq = pool.request();
      let mrWhere;
      if (byDocNo) {
        mrReq.input("docNo", sql.NVarChar(100), raw);
        mrWhere = "UPPER(mr.DocNo) = UPPER(@docNo)";
      } else {
        mrReq.input("id", sql.Int, numericId);
        mrWhere = "mr.MRId = @id";
      }

      const hdr = await mrReq.query(`
        SELECT mr.MRId, mr.DocNo, mr.CompanyId, mr.ProjectId, mr.Status, mr.FinYearId
        FROM   dbo.MaterialRequests mr
        WHERE  ${mrWhere}
      `);
      if (!hdr.recordset.length)
        return res.status(404).json({ error: "Material Request not found" });
      // No approval gate on prefill — approval enforced at PO creation

      const h = hdr.recordset[0];
      // MR items are PascalCase in dbo.MaterialRequestItems (ItemId, ItemName, UOMCode, Quantity).
      // Join Item_Master_Group to fill gaps in name/UOM and get current stock.
      const items = await pool.request().input("mrId", sql.Int, h.MRId).query(`
        SELECT
          mri.ItemId,
          mri.Quantity,
          COALESCE(NULLIF(mri.ItemName, ''), img.M_Name, '')             AS ItemName,
          COALESCE(NULLIF(mri.UOMCode,  ''), MAX(sl.UOM), '')           AS UOMCode,
          ISNULL(SUM(CASE WHEN sl.Type='IN'  THEN sl.Qty ELSE 0 END),0)
        - ISNULL(SUM(CASE WHEN sl.Type='OUT' THEN sl.Qty ELSE 0 END),0) AS AvailableStock
        FROM   dbo.MaterialRequestItems mri
        LEFT JOIN dbo.Item_Master_Group img
          ON CONVERT(NVARCHAR(100), img.M_Id) = CONVERT(NVARCHAR(100), mri.ItemId)
        LEFT JOIN dbo.StockLedger sl
          ON CONVERT(NVARCHAR(100), sl.ItemID) = CONVERT(NVARCHAR(100), mri.ItemId)
        WHERE  mri.MRId = @mrId
        GROUP BY mri.ItemId, mri.ItemName, mri.UOMCode, mri.Quantity, img.M_Name
      `);

      return res.json({
        referenceType: "MR",
        referenceId: h.MRId,
        referenceDocNo: h.DocNo,
        companyId: h.CompanyId,
        projectId: h.ProjectId,
        finYearId: h.FinYearId || null, // carry over fin year from the MR
        items: items.recordset.map((r) => ({
          ItemId: String(r.ItemId),
          ItemName: r.ItemName || "",
          UOMCode: r.UOMCode || "",
          Quantity: String(r.Quantity || ""),
          AvailableStock: Number(r.AvailableStock),
        })),
      });
    }

    return res.status(400).json({ error: "type must be GRN or MR" });
  } catch (err) {
    console.error("Issue prefill error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// ── PUT /:id/submit — Pending re-submission after rejection ───────────────────
router.put("/:id/submit", authenticateToken, requirePageRight("material-issues", "edit"), async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (isNaN(id)) return res.status(400).json({ error: "Invalid id" });
    const userEmail = req.user?.email;
    const result = await transition(
      "material-issues",
      id,
      "Pending",
      userEmail,
      req.user?.role,
    );
    res.json({ message: "Material Issue submitted for approval", ...result });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// ── PUT /:id/approve ──────────────────────────────────────────────────────────
router.put("/:id/approve", authenticateToken, async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (isNaN(id)) return res.status(400).json({ error: "Invalid id" });
    const result = await transition(
      "material-issues",
      id,
      "Approved",
      req.user?.email,
      req.user?.role,
      req.body?.note ?? null,
      req.user?.userId ?? req.user?.id ?? null,
    );
    await bumpCacheVersion("material-issues");
    res.json({ message: "Material Issue approved", ...result });
  } catch (err) {
    // Matches the newPayment.js/receivedPayment.js convention: an
    // authorization failure from transition()'s role gate is a 403, not a
    // generic 400 validation error.
    const status = err.message.includes("not authorized") ? 403 : 400;
    res.status(status).json({ error: err.message });
  }
});

// ── PUT /:id/reject ───────────────────────────────────────────────────────────
router.put("/:id/reject", authenticateToken, async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (isNaN(id)) return res.status(400).json({ error: "Invalid id" });
    const result = await transition(
      "material-issues",
      id,
      "Rejected",
      req.user?.email,
      req.user?.role,
      req.body?.note ?? null,
      req.user?.userId ?? req.user?.id ?? null,
    );
    await bumpCacheVersion("material-issues");
    res.json({ message: "Material Issue rejected", ...result });
  } catch (err) {
    const status = err.message.includes("not authorized") ? 403 : 400;
    res.status(status).json({ error: err.message });
  }
});
module.exports = router;
