const express = require("express");
const { parseId } = require("../middleware/validateRequest");
const router = express.Router();
const apiRateLimit = require("../middleware/apiRateLimit");
router.use(apiRateLimit);
const { getPool, sql } = require("../db");
const { projectPredicate, projectParamGuard, assertProjectRawAllowed } = require("../services/projectScope");

// Any :id route — refuse a BOQ whose project is outside the user's scope.
router.param("id", projectParamGuard("SELECT ProjectId FROM dbo.BOQ WHERE BoqID = @id"));
const { cache } = require("../middleware/cache");
const { bumpCacheVersion } = require("../redis");
const { checkPermissionForMethod } = require("../middleware/routePermission");
const { transition, guardEditAnyStage, restartApprovalCycle, getRecordStatus } = require("../services/approvalService");
const { snapshotRow, recordAmendment } = require("../services/amendmentLog");
const { floorsForBlock } = require("../services/projectFloors");
const { resolveAllowPostApproval } = require("../middleware/permissions");
const { requirePageRight } = require("../middleware/requirePageRight");
const { sortNatural } = require("../utils/routeHelpers");
const {
  lockNextDocNumber,
  backPatchRecordId,
} = require("../utils/docNumberLock");

// Approve/Reject are exempt — transition() (approvalService.js) is the real
// authority there (role whitelist / approval-inbox edit right / named
// workflow approver), not this blanket per-module permission gate.
router.use((req, res, next) => {
  if (req.path.endsWith("/approve") || req.path.endsWith("/reject")) return next();
  return checkPermissionForMethod("Engineering", "BOQ")(req, res, next);
});

// ─── Helpers ──────────────────────────────────────────────────────────────────

const requireUserEmail = (req, res) => {
  const email = req.user?.email;
  if (!email) {
    res.status(401).json({ error: "User context missing" });
    return null;
  }
  return email;
};

const parseJson = (val) => {
  if (!val) return null;
  return typeof val === "string" ? val : JSON.stringify(val);
};

const safeJson = (str) => {
  if (!str) return null;
  try {
    return JSON.parse(str);
  } catch {
    return null;
  }
};

// Wastage % on a BOQ item line, clamped to 0–100.
const wastageOf = (it) => Math.min(100, Math.max(0, parseFloat(it?.wastage ?? it?.wastagePct ?? it?.WastagePct) || 0));
// A line's Tax %, clamped to 0–100 (form rows send `tax`, saved rows carry TaxPct).
const taxOf = (r) => Math.min(100, Math.max(0, parseFloat(r?.tax ?? r?.TaxPct) || 0));
// The saved TotalAmount INCLUDES tax (decided 2026-12-15): every line's amount × (1 + Tax %).
//   items      Quantity × (1 + Wastage %) × Rate
//   activities Quantity × Rate
//   equipment  Quantity × Rate
// Migration 761 brought the BOQs saved before this into line with it.
const computeTotal = (items, activities, equipment = []) => {
  const withTax = (r, base) => base * (1 + taxOf(r) / 100);
  let sum = 0;
  if (Array.isArray(equipment)) {
    sum += equipment.reduce((s, eq) => s + withTax(eq, (parseFloat(eq.quantity) || 0) * (parseFloat(eq.rate) || 0)), 0);
  }
  if (Array.isArray(items)) {
    sum += items.reduce(
      (s, it) => s + withTax(it, (parseFloat(it.quantity) || 0) * (1 + wastageOf(it) / 100) * (parseFloat(it.rate) || 0)),
      0,
    );
  }
  if (Array.isArray(activities)) {
    sum += activities.reduce((s, ac) => s + withTax(ac, (parseFloat(ac.quantity) || 0) * (parseFloat(ac.rate) || 0)), 0);
  }
  return sum;
};

// Build the UOM-id lookup map: name → id
const buildUomMap = async (pool) => {
  try {
    const r = await pool
      .request()
      .query("SELECT Id, UOMName FROM dbo.UOMMaster WHERE IsActive = 1");
    const map = {};
    for (const row of r.recordset) map[row.UOMName] = row.Id;
    return map;
  } catch {
    return {};
  }
};

const syncBoqItems = async (transaction, sqlRef, boqID, items, uomMap) => {
  if (!Array.isArray(items) || items.length === 0) return;

  await transaction
    .request()
    .input("BoqID", sqlRef.Int, boqID)
    .query("DELETE FROM dbo.BoqItems WHERE BoqID = @BoqID");

  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const itemName = String(it.itemDescription || it.itemName || "").substring(
      0,
      255,
    );
    if (!itemName) continue;

    const qty = parseFloat(it.quantity) || 0;
    const rate = parseFloat(it.rate) || 0;
    const wastage = wastageOf(it);
    // Wastage is added on top of the quantity: Amount = Qty × (1 + Wastage %) × Rate.
    const amount = qty * (1 + wastage / 100) * rate || parseFloat(it.amount) || 0;
    const uomName = String(it.unit || it.uomName || it.uom || "").substring(
      0,
      50,
    );
    const uomId = uomMap[uomName] || null;

    await transaction
      .request()
      .input("BoqID", sqlRef.Int, boqID)
      .input("ActivityId", sqlRef.NVarChar(100), it.activityId || null)
      .input("ActivityName", sqlRef.NVarChar(255), it.activityName ? String(it.activityName).substring(0, 255) : null)
      .input("ItemId", sqlRef.NVarChar(100), it.itemId || null)
      .input("ItemName", sqlRef.NVarChar(255), itemName)
      .input("ItemCode", sqlRef.NVarChar(50), it.itemCode || null)
      .input("Description", sqlRef.NVarChar(sqlRef.MAX), it.description || null)
      .input("Quantity", sqlRef.Decimal(18, 4), qty)
      .input("UomId", sqlRef.Int, uomId)
      .input("UomName", sqlRef.NVarChar(50), uomName || null)
      .input("Rate", sqlRef.Decimal(18, 4), rate)
      .input("TaxPct", sqlRef.Decimal(5, 2), parseFloat(it.tax) || 0)
      .input("WastagePct", sqlRef.Decimal(5, 2), wastage)
      .input("LineAmount", sqlRef.Decimal(18, 2), amount)
      .input("SortOrder", sqlRef.Int, i).query(`
        INSERT INTO dbo.BoqItems
          (BoqID, ActivityId, ActivityName, ItemId, ItemName, ItemCode, Description,
           Quantity, WastagePct, UomId, UomName, Rate, TaxPct, LineAmount, SortOrder)
        VALUES
          (@BoqID, @ActivityId, @ActivityName, @ItemId, @ItemName, @ItemCode, @Description,
           @Quantity, @WastagePct, @UomId, @UomName, @Rate, @TaxPct, @LineAmount, @SortOrder)
      `);
  }
};

// A BOQ's equipment lines (dbo.BoqEquipment, migration 724): replaced wholesale on every save — an empty list clears
// them, so removing the last line sticks. Amount = Qty × Rate, like an item line.
const syncBoqEquipment = async (transaction, sqlRef, boqID, equipment) => {
  if (!Array.isArray(equipment)) return;
  await transaction.request().input("BoqID", sqlRef.Int, boqID).query("DELETE FROM dbo.BoqEquipment WHERE BoqID = @BoqID");
  for (let i = 0; i < equipment.length; i++) {
    const eq = equipment[i];
    const name = String(eq.equipmentName || "").trim().substring(0, 150);
    if (!name) continue;
    const qty = parseFloat(eq.quantity) || 0;
    const rate = parseFloat(eq.rate) || 0;
    const equipmentId = parseInt(eq.equipmentId, 10);
    await transaction
      .request()
      .input("BoqID", sqlRef.Int, boqID)
      .input("EquipmentId", sqlRef.Int, Number.isFinite(equipmentId) ? equipmentId : null)
      .input("EquipmentName", sqlRef.NVarChar(150), name)
      .input("EquipmentCode", sqlRef.NVarChar(30), eq.equipmentCode || null)
      .input("ActivityId", sqlRef.NVarChar(100), eq.activityId || null)
      .input("ActivityName", sqlRef.NVarChar(255), eq.activityName ? String(eq.activityName).substring(0, 255) : null)
      .input("Description", sqlRef.NVarChar(sqlRef.MAX), eq.description || null)
      .input("Quantity", sqlRef.Decimal(18, 4), qty)
      .input("UomName", sqlRef.NVarChar(50), String(eq.uomName || "").substring(0, 50) || null)
      .input("Rate", sqlRef.Decimal(18, 4), rate)
      .input("TaxPct", sqlRef.Decimal(5, 2), parseFloat(eq.tax) || 0)
      .input("LineAmount", sqlRef.Decimal(18, 2), Math.round(qty * rate * 100) / 100)
      .input("SortOrder", sqlRef.Int, i).query(`
        INSERT INTO dbo.BoqEquipment
          (BoqID, EquipmentId, EquipmentName, EquipmentCode, ActivityId, ActivityName, Description,
           Quantity, UomName, Rate, TaxPct, LineAmount, SortOrder)
        VALUES
          (@BoqID, @EquipmentId, @EquipmentName, @EquipmentCode, @ActivityId, @ActivityName, @Description,
           @Quantity, @UomName, @Rate, @TaxPct, @LineAmount, @SortOrder)`);
  }
};

const syncBoqActivities = async (
  transaction,
  sqlRef,
  boqID,
  activities,
  uomMap,
) => {
  if (!Array.isArray(activities) || activities.length === 0) return;

  await transaction
    .request()
    .input("BoqID", sqlRef.Int, boqID)
    .query("DELETE FROM dbo.BoqActivities WHERE BoqID = @BoqID");

  for (let i = 0; i < activities.length; i++) {
    const ac = activities[i];
    const activityName = String(
      ac.activityName || ac.description || "",
    ).substring(0, 255);
    if (!activityName) continue;

    const qty = parseFloat(ac.quantity) || 0;
    const rate = parseFloat(ac.rate) || 0;
    const amount = parseFloat(ac.amount) || qty * rate;
    const uomName = String(ac.unit || ac.uomName || ac.uom || "").substring(
      0,
      50,
    );
    const uomId = uomMap[uomName] || null;

    await transaction
      .request()
      .input("BoqID", sqlRef.Int, boqID)
      .input("ActivityId", sqlRef.NVarChar(100), ac.activityId || null)
      .input("ActivityName", sqlRef.NVarChar(255), activityName)
      .input("ActivityCode", sqlRef.NVarChar(50), ac.activityCode || null)
      .input("GroupId", sqlRef.NVarChar(100), ac.groupId || null)
      .input("GroupName", sqlRef.NVarChar(255), ac.groupName ? String(ac.groupName).substring(0, 255) : null)
      .input("Area", sqlRef.Decimal(18, 4), ac.area === "" || ac.area == null ? null : parseFloat(ac.area) || 0)
      .input("Description", sqlRef.NVarChar(sqlRef.MAX), ac.description || null)
      .input("Quantity", sqlRef.Decimal(18, 4), qty)
      .input("UomId", sqlRef.Int, uomId)
      .input("UomName", sqlRef.NVarChar(50), uomName || null)
      .input("Rate", sqlRef.Decimal(18, 4), rate)
      .input("TaxPct", sqlRef.Decimal(5, 2), parseFloat(ac.tax) || 0)
      .input("LineAmount", sqlRef.Decimal(18, 2), amount)
      .input("SortOrder", sqlRef.Int, i).query(`
        INSERT INTO dbo.BoqActivities
          (BoqID, ActivityId, ActivityName, ActivityCode, GroupId, GroupName, Area, Description,
           Quantity, UomId, UomName, Rate, TaxPct, LineAmount, SortOrder)
        VALUES
          (@BoqID, @ActivityId, @ActivityName, @ActivityCode, @GroupId, @GroupName, @Area, @Description,
           @Quantity, @UomId, @UomName, @Rate, @TaxPct, @LineAmount, @SortOrder)
      `);
  }
};

// ── GET /  (List with Pagination) ────────────────────────────────────────────
router.get("/", cache("boq", 300), async (req, res) => {
  try {
    // companyId is an optional narrowing — without it the list spans every company (still within the
    // caller's project scope).
    const companyId = parseInt(req.query.companyId, 10) || null;
    // projectId: the page's project filter (list grouped by project, like Material Request / PO).
    const projectId = parseInt(req.query.projectId, 10) || null;

    const pool = getPool();
    const page = Math.max(parseInt(req.query.page) || 1, 1);
    const limit = Math.min(Math.max(parseInt(req.query.limit) || 10, 1), 100);
    const offset = (page - 1) * limit;
    const search = (req.query.search || "").toString().trim();
    const status = (req.query.status || "").toString().trim();
    const where = [];
    if (companyId) where.push("b.CompanyId = @companyId");
    if (projectId) where.push("b.ProjectId = @projectId");
    if (req.projectScope) where.push(projectPredicate(req.projectScope, "b.ProjectId", "").trim());

    if (search) {
      where.push(`(
        b.BoqNo LIKE @search OR
        b.DocNo LIKE @search OR
        co.name LIKE @search OR
        pr.name LIKE @search OR
        b.Description LIKE @search
      )`);
    }

    if (status && status !== "All") {
      where.push("b.Status = @status");
    }

    const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const bindFilters = (request) => {
      if (companyId) request.input("companyId", sql.Int, companyId);
      if (projectId) request.input("projectId", sql.Int, projectId);
      if (search) request.input("search", sql.NVarChar(100), `%${search}%`);
      if (status && status !== "All") {
        request.input("status", sql.NVarChar(50), status);
      }
      return request;
    };

    // Totals over everything the filters match, not just this page: the page's figures used to add up
    // only the rows on screen. Rejected BOQs stay out of the value.
    const countResult = await bindFilters(pool.request()).query(`
      SELECT COUNT(*) AS total,
             ISNULL(SUM(CASE WHEN ISNULL(b.Status, 'Draft') <> 'Rejected' THEN b.TotalAmount ELSE 0 END), 0) AS totalValue,
             SUM(CASE WHEN b.Status = 'Pending' THEN 1 ELSE 0 END) AS pending,
             SUM(CASE WHEN b.Status = 'Approved' THEN 1 ELSE 0 END) AS approved
      FROM dbo.BOQ b
      LEFT JOIN dbo.enterprise co ON co.id = b.CompanyId
      LEFT JOIN dbo.enterprise pr ON pr.id = b.ProjectId
      ${whereSql}
    `);

    const total = parseInt(countResult.recordset[0].total);

    const result = await bindFilters(pool.request())
      .input("offset", sql.Int, offset)
      .input("limit", sql.Int, limit).query(`
        SELECT
          b.BoqID,
          b.BoqNo,
          b.BoqDate,
          b.CompanyId,
          co.name AS CompanyName,
          b.ProjectId,
          pr.name AS ProjectName,
          b.Description,
          b.TotalAmount,
          b.Status,
          b.Remarks,
          b.CreatedBy,
          b.CreatedAt,
          b.DocTypeId,
          b.DocNo,
          b.BlockId, blk.BlockName, b.FloorNo, b.RoomId,
          CASE WHEN rm.Id IS NULL THEN NULL ELSE CONCAT(rm.RoomName, CASE WHEN rmu.UnitName IS NULL THEN '' ELSE CONCAT(' (', rmu.UnitName, ')') END) END AS RoomName,
          td.Prefix AS DocTypePrefix,
          td.Description AS DocTypeDescription
        FROM dbo.BOQ b
        LEFT JOIN dbo.enterprise co ON co.id = b.CompanyId
        LEFT JOIN dbo.enterprise pr ON pr.id = b.ProjectId
        LEFT JOIN dbo.TypeOfDoc td ON td.TypeOfDocId = b.DocTypeId
        LEFT JOIN dbo.BlockMaster blk ON blk.Id = b.BlockId
        LEFT JOIN dbo.RoomMaster rm ON rm.Id = b.RoomId
        LEFT JOIN dbo.UnitMaster rmu ON rmu.Id = rm.UnitId
        ${whereSql}
        ORDER BY b.BoqID DESC
        OFFSET @offset ROWS
        FETCH NEXT @limit ROWS ONLY
      `);

    const sums = countResult.recordset[0];
    res.json({
      data: result.recordset,
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
      summary: {
        totalValue: Number(sums.totalValue) || 0,
        pending: Number(sums.pending) || 0,
        approved: Number(sums.approved) || 0,
      },
    });
  } catch (err) {
    console.error("GET BOQ error:", err);
    res.status(500).json({ error: err.message });
  }
});

// ── GET /:id ──────────────────────────────────────────────────────────────────
// ── Location (Block / Floor) ─────────────────────────────────────────────────────────────────────────────
// A BOQ is an estimation for one Block and Floor of its project. An activity can be estimated only once per
// project + block + floor: a second BOQ (not rejected) for the same place can't carry it again. (Older BOQs
// may still carry a RoomId from when the form asked for a room; it no longer narrows the check.)
const locOf = (v) => ({
  blockId: parseInt(v?.BlockId, 10) || null,
  floorNo: v?.FloorNo != null && String(v.FloorNo).trim() !== "" ? String(v.FloorNo).trim().slice(0, 20) : null,
  roomId: parseInt(v?.RoomId, 10) || null,
});
const activityIdsOf = (activities) =>
  [...new Set((activities || []).map((a) => (a?.activityId ?? a?.ActivityId ?? "").toString().trim()).filter(Boolean))];

// Activities of the given list already on another live BOQ for the same place: [{ ActivityId, ActivityName, BoqNo }].
async function activitiesAlreadyEstimated(pool, { projectId, blockId, floorNo, excludeBoqId, activityIds }) {
  if (!projectId || !blockId || !floorNo) return [];
  const r = pool.request()
    .input("P", sql.Int, projectId).input("Bl", sql.Int, blockId)
    .input("F", sql.NVarChar(20), floorNo)
    .input("X", sql.Int, excludeBoqId || 0);
  let idFilter = "";
  if (activityIds) {
    if (!activityIds.length) return [];
    activityIds.slice(0, 500).forEach((a, i) => r.input(`a${i}`, sql.NVarChar(100), a));
    idFilter = ` AND ba.ActivityId IN (${activityIds.slice(0, 500).map((_, i) => `@a${i}`).join(",")})`;
  }
  return (await r.query(`
    SELECT ba.ActivityId, MAX(ba.ActivityName) AS ActivityName, MAX(COALESCE(b.DocNo, b.BoqNo)) AS BoqNo
    FROM dbo.BoqActivities ba
    JOIN dbo.BOQ b ON b.BoqID = ba.BoqID
    WHERE b.ProjectId = @P AND b.BlockId = @Bl AND b.FloorNo = @F
      AND b.BoqID <> @X AND ISNULL(b.Status, '') NOT IN ('Rejected', 'Cancelled')
      AND ISNULL(ba.ActivityId, '') <> ''${idFilter}
    GROUP BY ba.ActivityId`)).recordset;
}

// GET /location-options?projectId=&blockId= — the chained dropdowns: blocks of the project, then the floors of
// the block. Floors come from the Floor Master (services/projectFloors.js): Auto Project Setup's floors for the
// block, floors added for the project in Civil Work DPR, floors already used by its units — always with Ground.
router.get("/location-options", async (req, res) => {
  const projectId = parseInt(req.query.projectId, 10) || null;
  const blockId = parseInt(req.query.blockId, 10) || null;
  if (!projectId) return res.json({ blocks: [], floors: [] });
  try {
    const pool = getPool();
    const blocks = (await pool.request().input("P", sql.Int, projectId).query(
      "SELECT Id AS id, BlockName AS name FROM dbo.BlockMaster WHERE ProjectId = @P AND IsActive = 1 ORDER BY BlockName")).recordset;
    sortNatural(blocks, "name");
    const floors = blockId ? await floorsForBlock(pool, projectId, blockId) : [];
    res.json({ blocks, floors });
  } catch (err) {
    console.error("BOQ location options error:", err.message);
    res.status(500).json({ error: "Couldn't load blocks / floors" });
  }
});

// GET /used-activities?projectId=&blockId=&floorNo=&excludeId= — activities already estimated for that place,
// so the form can leave them out of the activity picker.
router.get("/used-activities", async (req, res) => {
  try {
    const rows = await activitiesAlreadyEstimated(getPool(), {
      projectId: parseInt(req.query.projectId, 10) || null,
      ...locOf({ BlockId: req.query.blockId, FloorNo: req.query.floorNo }),
      excludeBoqId: parseInt(req.query.excludeId, 10) || null,
      activityIds: null,
    });
    res.json(rows.map((r) => ({ activityId: String(r.ActivityId), activityName: r.ActivityName, boqNo: r.BoqNo })));
  } catch (err) {
    console.error("BOQ used activities error:", err.message);
    res.status(500).json({ error: "Couldn't check activities already estimated" });
  }
});

const duplicateMessage = (dups) =>
  `Already estimated for this block and floor: ${dups.slice(0, 5).map((d) => `${d.ActivityName || d.ActivityId} (${d.BoqNo})`).join(", ")}${dups.length > 5 ? ` and ${dups.length - 5} more` : ""}. Remove ${dups.length === 1 ? "it" : "them"} or pick another location.`;

router.get("/:id", async (req, res) => {
  try {
    const pool = getPool();
    const result = await pool
      .request()
      .input("BoqID", sql.Int, parseInt(req.params.id, 10)).query(`
        SELECT
          b.*,
          co.name AS CompanyName,
          pr.name AS ProjectName,
          pr.logo AS ProjectLogo,
          blk.BlockName,
          CASE WHEN rm.Id IS NULL THEN NULL ELSE CONCAT(rm.RoomName, CASE WHEN rmu.UnitName IS NULL THEN '' ELSE CONCAT(' (', rmu.UnitName, ')') END) END AS RoomName,
          td.Prefix AS DocTypePrefix,
          td.Description AS DocTypeDescription
        FROM dbo.BOQ b
        LEFT JOIN dbo.enterprise co ON co.id = b.CompanyId
        LEFT JOIN dbo.enterprise pr ON pr.id = b.ProjectId
        LEFT JOIN dbo.TypeOfDoc td ON td.TypeOfDocId = b.DocTypeId
        LEFT JOIN dbo.BlockMaster blk ON blk.Id = b.BlockId
        LEFT JOIN dbo.RoomMaster rm ON rm.Id = b.RoomId
        LEFT JOIN dbo.UnitMaster rmu ON rmu.Id = rm.UnitId
        WHERE b.BoqID = @BoqID
      `);

    if (result.recordset.length === 0)
      return res.status(404).json({ error: "BOQ not found" });

    const boq = result.recordset[0];

    const itemsResult = await pool
      .request()
      .input("BoqID", sql.Int, boq.BoqID)
      .query(
        "SELECT * FROM dbo.BoqItems WHERE BoqID = @BoqID ORDER BY SortOrder",
      );

    const activitiesResult = await pool
      .request()
      .input("BoqID", sql.Int, boq.BoqID)
      .query(
        "SELECT * FROM dbo.BoqActivities WHERE BoqID = @BoqID ORDER BY SortOrder",
      );

    const equipmentResult = await pool
      .request()
      .input("BoqID", sql.Int, boq.BoqID)
      .query("SELECT * FROM dbo.BoqEquipment WHERE BoqID = @BoqID ORDER BY SortOrder");

    res.json({
      ...boq,
      BoqEquipment: equipmentResult.recordset,
      BoqItems:
        itemsResult.recordset.length > 0
          ? itemsResult.recordset
          : (safeJson(boq.BoqItems) ?? []),
      BoqActivities:
        activitiesResult.recordset.length > 0
          ? activitiesResult.recordset
          : (safeJson(boq.BoqActivities) ?? []),
    });
  } catch (err) {
    console.error("GET BOQ by id error:", err);
    res.status(500).json({ error: err.message });
  }
});

// ── POST /  (Create) ──────────────────────────────────────────────────────────
router.post("/", requirePageRight("boq", "create"), async (req, res) => {
  if (!(await assertProjectRawAllowed(req, res, req.body?.ProjectId))) return;
  const {
    BoqNo: boqNoFromClient,
    BoqDate,
    CompanyId,
    ProjectId,
    Description,
    BoqItems,
    BoqActivities,
    BoqEquipment,
    Status,
    Remarks,
    DocTypeId,
    finYear,
  } = req.body;
  const loc = locOf(req.body);

  const itemsArray = Array.isArray(BoqItems)
    ? BoqItems
    : (safeJson(parseJson(BoqItems)) ?? []);
  const activitiesArray = Array.isArray(BoqActivities)
    ? BoqActivities
    : (safeJson(parseJson(BoqActivities)) ?? []);
  // Undefined on a client that predates the Equipment tab — leave that BOQ's equipment as it is.
  const equipmentArray = BoqEquipment === undefined ? undefined : Array.isArray(BoqEquipment) ? BoqEquipment : (safeJson(parseJson(BoqEquipment)) ?? []);
  const itemsJson = JSON.stringify(itemsArray);
  const activitiesJson = JSON.stringify(activitiesArray);
  const totalAmount = computeTotal(itemsArray, activitiesArray, equipmentArray ?? []);

  let transaction;
  try {
    const userEmail = requireUserEmail(req, res);
    if (!userEmail) return;

    const pool = getPool();
    if (!loc.blockId || !loc.floorNo) {
      return res.status(400).json({ error: "Select the Block and Floor this BOQ is for." });
    }
    const dupsNew = await activitiesAlreadyEstimated(pool, {
      projectId: ProjectId ? parseInt(ProjectId, 10) : null, ...loc, excludeBoqId: null, activityIds: activityIdsOf(activitiesArray),
    });
    if (dupsNew.length) return res.status(400).json({ error: duplicateMessage(dupsNew) });
    const uomMap = await buildUomMap(pool);
    transaction = pool.transaction();
    await transaction.begin();

    let finalDocNo = null;
    if (DocTypeId) {
      finalDocNo = await lockNextDocNumber(transaction, sql, {
        docTypeId: parseInt(DocTypeId, 10),
        finYear,
        tableName: "BOQ",
        issuedBy: userEmail,
      });
    } else {
      finalDocNo = boqNoFromClient || null;
    }

    if (!finalDocNo) {
      await transaction.rollback();
      return res.status(400).json({
        error: "BoqNo is required. Select a document type or enter manually.",
      });
    }

    const result = await transaction
      .request()
      .input("BoqNo", sql.NVarChar(100), finalDocNo)
      .input("BoqDate", sql.Date, BoqDate || null)
      .input("CompanyId", sql.Int, CompanyId ? parseInt(CompanyId, 10) : null)
      .input("ProjectId", sql.Int, ProjectId ? parseInt(ProjectId, 10) : null)
      .input("Description", sql.NVarChar(sql.MAX), Description || null)
      .input("TotalAmount", sql.Decimal(18, 2), totalAmount)
      .input("Status", sql.NVarChar(50), Status || "Draft")
      .input("Remarks", sql.NVarChar(sql.MAX), Remarks || null)
      .input("DocTypeId", sql.Int, DocTypeId ? parseInt(DocTypeId, 10) : null)
      .input("DocNo", sql.NVarChar(100), finalDocNo)
      .input("CreatedBy", sql.NVarChar(100), userEmail)
      .input("CreatedAt", sql.DateTime2, new Date())
      .input("BoqItems", sql.NVarChar(sql.MAX), itemsJson)
      .input("BoqActivities", sql.NVarChar(sql.MAX), activitiesJson)
      .input("BlockId", sql.Int, loc.blockId).input("FloorNo", sql.NVarChar(20), loc.floorNo).input("RoomId", sql.Int, loc.roomId).query(`
        INSERT INTO dbo.BOQ (
          BoqNo, BoqDate, CompanyId, ProjectId, Description,
          TotalAmount, Status, Remarks, DocTypeId, DocNo,
          CreatedBy, CreatedAt, BoqItems, BoqActivities, BlockId, FloorNo, RoomId
        )
        OUTPUT INSERTED.BoqID
        VALUES (
          @BoqNo, @BoqDate, @CompanyId, @ProjectId, @Description,
          @TotalAmount, @Status, @Remarks, @DocTypeId, @DocNo,
          @CreatedBy, @CreatedAt, @BoqItems, @BoqActivities, @BlockId, @FloorNo, @RoomId
        )
      `);

    const newId = result.recordset[0].BoqID;

    await syncBoqItems(transaction, sql, newId, itemsArray, uomMap);
    await syncBoqActivities(transaction, sql, newId, activitiesArray, uomMap);
    await syncBoqEquipment(transaction, sql, newId, equipmentArray);
    if (equipmentArray) await transaction.request().input("Id", sql.Int, newId).input("J", sql.NVarChar(sql.MAX), JSON.stringify(equipmentArray))
      .query("UPDATE dbo.BOQ SET BoqEquipment = @J WHERE BoqID = @Id");

    if (DocTypeId) {
      await backPatchRecordId(transaction, sql, finalDocNo, "BOQ", newId);
    }

    await transaction.commit();
    await bumpCacheVersion("boq");

    // Auto-submit: move Draft → Pending so it appears in approval inbox
    try {
      await transition(
        "boq",
        newId,
        "Pending",
        req.user?.email,
        req.user?.role,
      );
      await bumpCacheVersion("boq");
    } catch (e) {
      console.warn("[BOQ auto-submit]", e.message);
    }

    res.status(201).json({
      message: "BOQ created successfully",
      BoqID: newId,
      BoqNo: finalDocNo,
    });
  } catch (err) {
    try {
      if (transaction) await transaction.rollback();
    } catch (_) {}
    console.error("POST BOQ error:", err);
    res.status(500).json({ error: err.message });
  }
});

// ── PUT /:id  (Update) ────────────────────────────────────────────────────────
router.put("/:id", requirePageRight("boq", "edit"), async (req, res) => {
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ error: "Invalid id" });
  if (!(await assertProjectRawAllowed(req, res, req.body?.ProjectId))) return;
  const {
    BoqNo,
    BoqDate,
    CompanyId,
    ProjectId,
    Description,
    BoqItems,
    BoqActivities,
    BoqEquipment,
    Status,
    Remarks,
    DocTypeId,
    DocNo,
  } = req.body;
  const locSent = locOf(req.body);

  const itemsArray = Array.isArray(BoqItems)
    ? BoqItems
    : (safeJson(parseJson(BoqItems)) ?? []);
  const activitiesArray = Array.isArray(BoqActivities)
    ? BoqActivities
    : (safeJson(parseJson(BoqActivities)) ?? []);
  // Undefined on a client that predates the Equipment tab — leave that BOQ's equipment as it is.
  const equipmentArray = BoqEquipment === undefined ? undefined : Array.isArray(BoqEquipment) ? BoqEquipment : (safeJson(parseJson(BoqEquipment)) ?? []);
  const itemsJson = JSON.stringify(itemsArray);
  const activitiesJson = JSON.stringify(activitiesArray);
  let totalAmount = computeTotal(itemsArray, activitiesArray, equipmentArray ?? []);

  let transaction;
  try {
    const userEmail = requireUserEmail(req, res);
    if (!userEmail) return;

    const currentStatus = await getRecordStatus("boq", id);
    const allowPostApproval = await resolveAllowPostApproval(req, "boq");
    // Pending is editable and stays Pending; Approved (with the post-approval right) goes back for approval.
    await guardEditAnyStage("boq", id, { allowPostApproval });
    const wasApproved = currentStatus === "Approved";
    const wasPending = currentStatus === "Pending";

    const pool = getPool();
    const beforeSnapshot = wasApproved
      ? await snapshotRow(pool, "dbo.BOQ", "BoqID", id)
      : null;
    // Editing an already-Approved BOQ must go back through approval —
    // ignore whatever status the client sent (the form submits the
    // record's own current status, i.e. "Approved", which used to just
    // stay Approved with no re-approval since the resubmit check below
    // only fires for Draft/Rejected). Mirrors journalVoucher.js's
    // wasApproved handling. BOQ doesn't post to GL directly, so no
    // reversal needed.
    const effectiveStatus = wasApproved || wasPending ? "Pending" : Status || "Draft";
    // The form always sends the location; an amendment or an older BOQ edited without one keeps what is saved.
    const saved = (await pool.request().input("Id", sql.Int, id).query("SELECT BlockId, FloorNo, RoomId FROM dbo.BOQ WHERE BoqID = @Id")).recordset[0] || {};
    const loc = locSent.blockId || locSent.floorNo ? locSent : locOf(saved);
    // A client without the Equipment tab sends none: the saved equipment still counts in the total.
    if (equipmentArray === undefined) {
      const kept = (await pool.request().input("Id", sql.Int, id)
        .query("SELECT ISNULL(SUM(Quantity * Rate * (1 + ISNULL(TaxPct, 0) / 100.0)), 0) AS t FROM dbo.BoqEquipment WHERE BoqID = @Id")).recordset[0].t;
      totalAmount += Number(kept) || 0;
    }
    const dupsEdit = await activitiesAlreadyEstimated(pool, {
      projectId: ProjectId ? parseInt(ProjectId, 10) : null, ...loc, excludeBoqId: id, activityIds: activityIdsOf(activitiesArray),
    });
    if (dupsEdit.length) return res.status(400).json({ error: duplicateMessage(dupsEdit) });
    const uomMap = await buildUomMap(pool);
    transaction = pool.transaction();
    await transaction.begin();

    const result = await transaction
      .request()
      .input("BoqID", sql.Int, id)
      .input("BlockId", sql.Int, loc.blockId).input("FloorNo", sql.NVarChar(20), loc.floorNo).input("RoomId", sql.Int, loc.roomId)
      .input("BoqNo", sql.NVarChar(100), BoqNo || null)
      .input("BoqDate", sql.Date, BoqDate || null)
      .input("CompanyId", sql.Int, CompanyId ? parseInt(CompanyId, 10) : null)
      .input("ProjectId", sql.Int, ProjectId ? parseInt(ProjectId, 10) : null)
      .input("Description", sql.NVarChar(sql.MAX), Description || null)
      .input("TotalAmount", sql.Decimal(18, 2), totalAmount)
      .input("Status", sql.NVarChar(50), effectiveStatus)
      .input("Remarks", sql.NVarChar(sql.MAX), Remarks || null)
      .input("DocTypeId", sql.Int, DocTypeId ? parseInt(DocTypeId, 10) : null)
      .input("DocNo", sql.NVarChar(100), DocNo || null)
      .input("UpdatedBy", sql.NVarChar(100), userEmail)
      .input("UpdatedAt", sql.DateTime2, new Date())
      .input("BoqItems", sql.NVarChar(sql.MAX), itemsJson)
      .input("BoqActivities", sql.NVarChar(sql.MAX), activitiesJson).query(`
        UPDATE dbo.BOQ SET
          BoqNo = @BoqNo, BoqDate = @BoqDate, CompanyId = @CompanyId,
          ProjectId = @ProjectId, Description = @Description, TotalAmount = @TotalAmount,
          Status = @Status, Remarks = @Remarks, DocTypeId = @DocTypeId,
          DocNo = @DocNo, UpdatedBy = @UpdatedBy, UpdatedAt = @UpdatedAt,
          BoqItems = @BoqItems, BoqActivities = @BoqActivities,
          BlockId = @BlockId, FloorNo = @FloorNo, RoomId = @RoomId
        WHERE BoqID = @BoqID
      `);

    if (result.rowsAffected[0] === 0) {
      await transaction.rollback();
      return res.status(404).json({ error: "BOQ not found" });
    }

    await syncBoqItems(transaction, sql, id, itemsArray, uomMap);
    await syncBoqActivities(transaction, sql, id, activitiesArray, uomMap);
    await syncBoqEquipment(transaction, sql, id, equipmentArray);
    if (equipmentArray) await transaction.request().input("Id", sql.Int, id).input("J", sql.NVarChar(sql.MAX), JSON.stringify(equipmentArray))
      .query("UPDATE dbo.BOQ SET BoqEquipment = @J WHERE BoqID = @Id");

    await transaction.commit();
    await bumpCacheVersion("boq");

    // Edited while Pending: it stays Pending, but earlier sign-offs were given to the old figures, so the
    // approval starts again from level 1 (same as Journal Voucher and Fund Transfer).
    if (wasPending) {
      try {
        await restartApprovalCycle("boq", id, userEmail, req.user?.role, null, null, req.user?.userId ?? req.user?.id ?? null);
      } catch (cycleErr) {
        console.error("[boq] could not restart approval cycle after pending edit:", cycleErr.message);
      }
    }

    // Re-submit to Pending if record was reverted to Draft (e.g. after edit).
    // For a genuinely Rejected record, transition()'s Pending branch writes a
    // fresh Level=0 marker, which restarts approval at level 1 regardless of
    // what was approved before the rejection (see approvalService.js's
    // currentCycleCutoffSql).
    let resubmitted = false;
    try {
      const currentStatus = await (async () => {
        const pool = getPool();
        const r = await pool
          .request()
          .input("id", sql.Int, id)
          .query("SELECT Status FROM dbo.BOQ WHERE BoqID = @id");
        return r.recordset[0]?.Status;
      })();
      if (currentStatus === "Draft" || currentStatus === "Rejected") {
        await transition("boq", id, "Pending", req.user?.email, req.user?.role);
        await bumpCacheVersion("boq");
        resubmitted = true;
      }
    } catch (e) {
      console.warn("[BOQ auto-submit on update]", e.message);
    }

    if (wasApproved && beforeSnapshot) {
      try {
        const afterSnapshot = await snapshotRow(pool, "dbo.BOQ", "BoqID", id);
        await recordAmendment({
          refDocType: "boq",
          refDocId: id,
          refDocNo: afterSnapshot?.DocNo || afterSnapshot?.BoqNo || beforeSnapshot.DocNo || beforeSnapshot.BoqNo,
          projectName: null,
          companyName: null,
          changedBy: userEmail,
          before: beforeSnapshot,
          after: afterSnapshot,
        });
      } catch (logErr) {
        console.error("Amendment log error (boq):", logErr.message);
      }
    }

    res.json({
      message: wasApproved
        ? "BOQ updated — sent back for approval"
        : resubmitted
          ? "BOQ updated and re-submitted for approval"
          : "BOQ updated successfully",
      reopenedForApproval: wasApproved,
      resubmitted,
    });
  } catch (err) {
    try {
      if (transaction) await transaction.rollback();
    } catch (_) {}
    console.error("PUT BOQ error:", err);
    res.status(500).json({ error: err.message });
  }
});

// ── DELETE /:id ───────────────────────────────────────────────────────────────
router.delete("/:id", requirePageRight("boq", "delete"), async (req, res) => {
  let transaction;
  try {
    const boqID = parseId(req.params.id);
    if (!boqID) return res.status(400).json({ error: "Invalid id" });
    const pool = getPool();

    // Block deletion if this BOQ is linked to any Work Order
    const woCheck = await pool
      .request()
      .input("BoqID", sql.Int, boqID)
      .query(
        "SELECT TOP 1 Id, DocumentNumber FROM dbo.WorkOrderHeader WHERE BoqID = @BoqID",
      );
    if (woCheck.recordset.length > 0) {
      const wo = woCheck.recordset[0];
      return res.status(409).json({
        error: `Cannot delete: this BOQ is linked to Work Order "${wo.DocumentNumber || wo.Id}". Remove the link from the Work Order first.`,
      });
    }

    transaction = pool.transaction();
    await transaction.begin();

    await transaction
      .request()
      .input("BoqID", sql.Int, boqID)
      .query("DELETE FROM dbo.BoqItems WHERE BoqID = @BoqID");

    await transaction
      .request()
      .input("BoqID", sql.Int, boqID)
      .query("DELETE FROM dbo.BoqActivities WHERE BoqID = @BoqID");

    await transaction
      .request()
      .input("BoqID", sql.Int, boqID)
      .query("DELETE FROM dbo.BoqEquipment WHERE BoqID = @BoqID");

    const result = await transaction
      .request()
      .input("BoqID", sql.Int, boqID)
      .query("DELETE FROM dbo.BOQ WHERE BoqID = @BoqID");

    if (result.rowsAffected[0] === 0) {
      await transaction.rollback();
      return res.status(404).json({ error: "BOQ not found" });
    }

    await transaction.commit();

    await bumpCacheVersion("boq");
    res.json({ message: "BOQ deleted successfully" });
  } catch (err) {
    try {
      if (transaction) await transaction.rollback();
    } catch (_) {}
    console.error("DELETE BOQ error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// ── Approval routes ───────────────────────────────────────────────────────────

// Unified transition endpoint used by the BOQ preview panel
router.post("/:id/transition", async (req, res) => {
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ error: "Invalid id" });
  const { action } = req.body;
  try {
    const userEmail = requireUserEmail(req, res);
    if (!userEmail) return;
    const targetStatus =
      action === "submit" ? "Pending" :
      action === "approve" ? "Approved" :
      action === "reject" ? "Rejected" : null;
    if (!targetStatus) return res.status(400).json({ error: `Unknown action: ${action}` });
    const result = await transition("boq", id, targetStatus, userEmail, req.user?.role, req.body.note || null, req.user?.userId ?? req.user?.id ?? null);
    await bumpCacheVersion("boq");
    res.json({ message: `BOQ ${action}d`, ...result });
  } catch (err) {
    res.status(err.message.includes("not authorized") ? 403 : 400).json({ error: err.message });
  }
});

router.put("/:id/submit", requirePageRight("boq", "edit"), async (req, res) => {
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ error: "Invalid id" });
  try {
    const userEmail = requireUserEmail(req, res);
    if (!userEmail) return;
    const result = await transition(
      "boq",
      id,
      "Pending",
      userEmail,
      req.user?.role,
    );
    await bumpCacheVersion("boq");
    res.json({ message: "BOQ submitted for approval", ...result });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.put("/:id/approve", async (req, res) => {
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ error: "Invalid id" });
  try {
    const userEmail = requireUserEmail(req, res);
    if (!userEmail) return;
    const result = await transition(
      "boq",
      id,
      "Approved",
      userEmail,
      req.user?.role,
      null,
      req.user?.userId ?? req.user?.id ?? null,
    );
    await bumpCacheVersion("boq");
    res.json({ message: "BOQ approved", ...result });
  } catch (err) {
    res
      .status(err.message.includes("not authorized") ? 403 : 400)
      .json({ error: err.message });
  }
});

router.put("/:id/reject", async (req, res) => {
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ error: "Invalid id" });
  const { note } = req.body;
  try {
    const userEmail = requireUserEmail(req, res);
    if (!userEmail) return;
    const result = await transition(
      "boq",
      id,
      "Rejected",
      userEmail,
      req.user?.role,
      note || null,
      req.user?.userId ?? req.user?.id ?? null,
    );
    await bumpCacheVersion("boq");
    res.json({ message: "BOQ rejected", ...result });
  } catch (err) {
    res
      .status(err.message.includes("not authorized") ? 403 : 400)
      .json({ error: err.message });
  }
});

module.exports = router;
