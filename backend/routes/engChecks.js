// Engineering checks (migration 795): quality checks done on an approved BOQ's activity lines.
//
//   Check Master       /types                 the checks that can be done, with their readings and files
//   Activity setup     /activity/:activityId  which checks an Engineering activity needs, in order, and what one
//                                             checked unit is called ("Pile") — or the whole line checked once
//   Checking           /boqs, /boq/:boqId/line/:activityId, /checks...  a BOQ line's units and their checks
//   Approval           /:checkId/approve | reject | revision  through approvalService ("eng-check"), so the checks
//                                             also show in the Approval Inbox
//   Material           /units/:unitId/materials  material used per unit — a reference only, never moves stock
//   Civil Work DPR     /summary               read-only progress for a project / block / floor
//   Work Types         /work-types            the types an activity's BOQ line is broken down into (migration 796)
//
// A BOQ line's units are created from its quantity (one per whole unit) the first time the line is opened, and
// topped up if an edit raises the quantity. A line broken down by type in the BOQ gets one unit per number of each
// type instead, grouped by type. A check opens only once the check before it (in the activity's order)
// is approved for that unit.
const express = require("express");
const multer = require("multer");
const router = express.Router();
const apiRateLimit = require("../middleware/apiRateLimit");
router.use(apiRateLimit);
const { getPool, sql } = require("../db");
const { requirePageRight } = require("../middleware/requirePageRight");
const { projectPredicate, projectParamGuard, projectAllowed } = require("../services/projectScope");
const { transition } = require("../services/approvalService");
const { requireUserEmail } = require("../utils/routeHelpers");

const PAGE = "engineering-checking";
const MASTER_PAGE = "engineering-check-master";
const ACTIVITY_PAGE = "engineering-activity-master";
const MODULE = "eng-check";
const MAX_UNITS = 2000;
const MAX_FILE_BYTES = 10 * 1024 * 1024;
const MAX_FILES_PER_SLOT = 10;
const FIELD_KINDS = new Set(["number", "text", "date", "choice", "passfail"]);
const DOC_MIME = /^(image\/|application\/pdf$|application\/msword$|application\/vnd\.openxmlformats-officedocument\.|application\/vnd\.ms-excel$|text\/csv$)/i;

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_FILE_BYTES } });

const UNIT_PROJECT_SQL = "SELECT b.ProjectId FROM dbo.EngCheckUnit u JOIN dbo.BOQ b ON b.BoqID = u.BoqID WHERE u.Id = @id";
const CHECK_PROJECT_SQL = `SELECT b.ProjectId FROM dbo.EngCheck c JOIN dbo.EngCheckUnit u ON u.Id = c.UnitId
                           JOIN dbo.BOQ b ON b.BoqID = u.BoqID WHERE c.Id = @id`;
router.param("boqId", projectParamGuard("SELECT ProjectId FROM dbo.BOQ WHERE BoqID = @id"));
router.param("unitId", projectParamGuard(UNIT_PROJECT_SQL));
router.param("checkId", projectParamGuard(CHECK_PROJECT_SQL));
router.param("fileId", projectParamGuard(`SELECT b.ProjectId FROM dbo.EngCheckFile f JOIN dbo.EngCheck c ON c.Id = f.CheckId
  JOIN dbo.EngCheckUnit u ON u.Id = c.UnitId JOIN dbo.BOQ b ON b.BoqID = u.BoqID WHERE f.Id = @id`));
router.param("materialId", projectParamGuard(`SELECT b.ProjectId FROM dbo.EngCheckMaterial m JOIN dbo.EngCheckUnit u ON u.Id = m.UnitId
  JOIN dbo.BOQ b ON b.BoqID = u.BoqID WHERE m.Id = @id`));

const toId = (v) => {
  const n = parseInt(v, 10);
  return Number.isInteger(n) && n > 0 ? n : null;
};
const actor = (req) => req.user?.email || req.user?.name || "system";
const userIdOf = (req) => req.user?.userId ?? req.user?.id ?? null;
const parseList = (raw) => {
  try {
    const v = typeof raw === "string" ? JSON.parse(raw) : raw;
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
};
const parseObj = (raw) => {
  try {
    const v = typeof raw === "string" ? JSON.parse(raw) : raw;
    return v && typeof v === "object" && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
};
const fail = (res, err, where) => {
  console.error(`[eng-checks] ${where}:`, err.message);
  res.status(err.status || 500).json({ error: err.status ? err.message : "Something went wrong — try again." });
};
const httpError = (status, message) => Object.assign(new Error(message), { status });

// ── Check type definitions ───────────────────────────────────────────────────────────────────────────────────────────
const slug = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 40);

// Cleans a check type's readings and files as sent by Check Master; throws a 400 naming the first problem.
function cleanDefinition(body) {
  const name = String(body.name || "").trim();
  if (!name) throw httpError(400, "Give the check a name.");
  if (name.length > 120) throw httpError(400, "The name can be at most 120 characters.");
  const fields = parseList(body.fields).map((f, i) => {
    const label = String(f?.label || "").trim();
    if (!label) throw httpError(400, `Reading ${i + 1} has no label.`);
    const kind = String(f.kind || "");
    if (!FIELD_KINDS.has(kind)) throw httpError(400, `"${label}" has an unknown kind.`);
    const out = { key: slug(f.key || label) || `f${i + 1}`, label: label.slice(0, 80), kind, required: !!f.required };
    if (kind === "number" && f.unit) out.unit = String(f.unit).trim().slice(0, 50);
    if (kind === "choice") {
      const options = [...new Set(parseList(f.options).map((o) => String(o).trim()).filter(Boolean))].slice(0, 30);
      if (options.length < 2) throw httpError(400, `"${label}" needs at least two choices.`);
      out.options = options;
    }
    return out;
  });
  const files = parseList(body.files).map((f, i) => {
    const label = String(f?.label || "").trim();
    if (!label) throw httpError(400, `File ${i + 1} has no label.`);
    return { key: slug(f.key || label) || `file${i + 1}`, label: label.slice(0, 80), accept: f.accept === "image" ? "image" : "any", required: !!f.required };
  });
  const dupe = (list) => list.find((x, i) => list.findIndex((y) => y.key === x.key) !== i);
  if (dupe(fields)) throw httpError(400, `Two readings are both called "${dupe(fields).label}".`);
  if (dupe(files)) throw httpError(400, `Two files are both called "${dupe(files).label}".`);
  if (!fields.length && !files.length) throw httpError(400, "A check needs at least one reading or one file.");
  return {
    name,
    description: body.description ? String(body.description).trim().slice(0, 500) : null,
    fields,
    files,
    isActive: body.isActive === undefined ? true : !!body.isActive,
  };
}

const typeRow = (r) => ({
  id: r.Id,
  name: r.Name,
  description: r.Description,
  fields: parseList(r.FieldsJson),
  files: parseList(r.FilesJson),
  isActive: !!r.IsActive,
  activityCount: r.ActivityCount ?? 0,
  checkCount: r.CheckCount ?? 0,
});

router.get("/types", async (_req, res) => {
  try {
    const r = await getPool().request().query(`
      SELECT t.*,
             (SELECT COUNT(*) FROM dbo.EngActivityCheck ac WHERE ac.CheckTypeId = t.Id) AS ActivityCount,
             (SELECT COUNT(*) FROM dbo.EngCheck c WHERE c.CheckTypeId = t.Id) AS CheckCount
      FROM dbo.EngCheckType t ORDER BY t.Name`);
    res.json(r.recordset.map(typeRow));
  } catch (err) {
    fail(res, err, "GET /types");
  }
});

router.post("/types", requirePageRight(MASTER_PAGE, "create"), async (req, res) => {
  try {
    const d = cleanDefinition(req.body || {});
    const r = await getPool().request()
      .input("name", sql.NVarChar(120), d.name)
      .input("desc", sql.NVarChar(500), d.description)
      .input("fields", sql.NVarChar(sql.MAX), JSON.stringify(d.fields))
      .input("files", sql.NVarChar(sql.MAX), JSON.stringify(d.files))
      .input("active", sql.Bit, d.isActive)
      .input("by", sql.NVarChar(200), actor(req))
      .query(`IF EXISTS (SELECT 1 FROM dbo.EngCheckType WHERE Name = @name) SELECT CAST(NULL AS INT) AS Id
              ELSE BEGIN
                INSERT INTO dbo.EngCheckType (Name, Description, FieldsJson, FilesJson, IsActive, CreatedBy)
                OUTPUT INSERTED.Id VALUES (@name, @desc, @fields, @files, @active, @by)
              END`);
    const id = r.recordset[0]?.Id;
    if (!id) return res.status(409).json({ error: `A check called "${d.name}" already exists.` });
    res.status(201).json({ id, message: "Check added" });
  } catch (err) {
    fail(res, err, "POST /types");
  }
});

router.put("/types/:typeId", requirePageRight(MASTER_PAGE, "edit"), async (req, res) => {
  const id = toId(req.params.typeId);
  if (!id) return res.status(400).json({ error: "Invalid id" });
  try {
    const d = cleanDefinition(req.body || {});
    const pool = getPool();
    const clash = await pool.request().input("id", sql.Int, id).input("name", sql.NVarChar(120), d.name)
      .query("SELECT 1 FROM dbo.EngCheckType WHERE Name = @name AND Id <> @id");
    if (clash.recordset.length) return res.status(409).json({ error: `A check called "${d.name}" already exists.` });
    const r = await pool.request()
      .input("id", sql.Int, id)
      .input("name", sql.NVarChar(120), d.name)
      .input("desc", sql.NVarChar(500), d.description)
      .input("fields", sql.NVarChar(sql.MAX), JSON.stringify(d.fields))
      .input("files", sql.NVarChar(sql.MAX), JSON.stringify(d.files))
      .input("active", sql.Bit, d.isActive)
      .query(`UPDATE dbo.EngCheckType SET Name = @name, Description = @desc, FieldsJson = @fields, FilesJson = @files,
                     IsActive = @active, UpdatedAt = SYSDATETIME() WHERE Id = @id`);
    if (!r.rowsAffected[0]) return res.status(404).json({ error: "Check not found" });
    res.json({ message: "Check saved" });
  } catch (err) {
    fail(res, err, "PUT /types/:id");
  }
});

router.delete("/types/:typeId", requirePageRight(MASTER_PAGE, "delete"), async (req, res) => {
  const id = toId(req.params.typeId);
  if (!id) return res.status(400).json({ error: "Invalid id" });
  try {
    const pool = getPool();
    const used = await pool.request().input("id", sql.Int, id).query(`
      SELECT (SELECT COUNT(*) FROM dbo.EngActivityCheck WHERE CheckTypeId = @id) AS acts,
             (SELECT COUNT(*) FROM dbo.EngCheck WHERE CheckTypeId = @id) AS checks`);
    const { acts, checks } = used.recordset[0];
    if (checks) return res.status(409).json({ error: `${checks} check${checks === 1 ? " has" : "s have"} been done with it — make it inactive instead.` });
    if (acts) return res.status(409).json({ error: `${acts} activit${acts === 1 ? "y uses" : "ies use"} it — remove it from ${acts === 1 ? "that activity" : "those activities"} first, or make it inactive.` });
    await pool.request().input("id", sql.Int, id).query("DELETE FROM dbo.EngCheckType WHERE Id = @id");
    res.json({ message: "Check deleted" });
  } catch (err) {
    fail(res, err, "DELETE /types/:id");
  }
});

// ── Activity setup ───────────────────────────────────────────────────────────────────────────────────────────────────
async function readTemplate(executor, activityId) {
  const r = await executor.request().input("a", sql.Int, activityId).query(`
    SELECT ac.Id AS linkId, ac.CheckTypeId AS checkTypeId, ac.SortOrder AS sortOrder,
           t.Name AS name, t.FieldsJson, t.FilesJson, t.IsActive AS isActive
    FROM dbo.EngActivityCheck ac JOIN dbo.EngCheckType t ON t.Id = ac.CheckTypeId
    WHERE ac.ActivityId = @a ORDER BY ac.SortOrder, ac.Id;
    SELECT UnitName FROM dbo.EngActivityCheckSetup WHERE ActivityId = @a;`);
  return {
    unitName: r.recordsets[1][0]?.UnitName ?? null,
    checks: r.recordsets[0].map((c) => ({
      linkId: c.linkId,
      checkTypeId: c.checkTypeId,
      sortOrder: c.sortOrder,
      name: c.name,
      isActive: !!c.isActive,
      fields: parseList(c.FieldsJson),
      files: parseList(c.FilesJson),
    })),
  };
}

router.get("/activity/:activityId", async (req, res) => {
  const activityId = toId(req.params.activityId);
  if (!activityId) return res.status(400).json({ error: "Invalid activity" });
  try {
    const t = await readTemplate(getPool(), activityId);
    res.json({ unitName: t.unitName, checks: t.checks.map(({ fields, files, ...c }) => ({ ...c, readings: fields.length, fileSlots: files.length })) });
  } catch (err) {
    fail(res, err, "GET /activity/:id");
  }
});

// PUT — the activity's whole setup: { unitName: "Pile" | null, checkTypeIds: [in order] }.
router.put("/activity/:activityId", requirePageRight(ACTIVITY_PAGE, "edit"), async (req, res) => {
  const activityId = toId(req.params.activityId);
  if (!activityId) return res.status(400).json({ error: "Invalid activity" });
  const unitName = req.body?.unitName ? String(req.body.unitName).trim().slice(0, 40) || null : null;
  const ids = [...new Set(parseList(req.body?.checkTypeIds).map(toId).filter(Boolean))];
  const pool = getPool();
  const tx = new sql.Transaction(pool);
  try {
    await tx.begin();
    const act = await tx.request().input("a", sql.Int, activityId)
      .query("SELECT activity_type FROM dbo.EngineeringActivityMaster WHERE id = @a");
    if (!act.recordset.length) throw httpError(404, "Activity not found");
    if (Number(act.recordset[0].activity_type) !== 1) throw httpError(400, "Checks are set on an activity, not on a group.");
    if (ids.length) {
      const known = await tx.request().query(`SELECT Id FROM dbo.EngCheckType WHERE Id IN (${ids.join(",")})`);
      if (known.recordset.length !== ids.length) throw httpError(400, "One of the checks no longer exists.");
    }
    // A check that has been done on this activity can't be taken off it.
    const done = await tx.request().input("a", sql.Int, activityId).query(`
      SELECT DISTINCT t.Id, t.Name FROM dbo.EngCheck c JOIN dbo.EngCheckUnit u ON u.Id = c.UnitId
      JOIN dbo.EngCheckType t ON t.Id = c.CheckTypeId WHERE u.ActivityId = @a`);
    const dropped = done.recordset.filter((d) => !ids.includes(d.Id));
    if (dropped.length) throw httpError(409, `${dropped.map((d) => d.Name).join(", ")} ${dropped.length === 1 ? "has" : "have"} already been done on BOQs — ${dropped.length === 1 ? "it stays" : "they stay"} on this activity.`);
    // Whole line ↔ per unit can't change once units exist; renaming the unit can (labels follow).
    const units = await tx.request().input("a", sql.Int, activityId).query(`
      SELECT SUM(CASE WHEN UnitNo = 0 THEN 1 ELSE 0 END) AS whole, SUM(CASE WHEN UnitNo > 0 THEN 1 ELSE 0 END) AS per
      FROM dbo.EngCheckUnit WHERE ActivityId = @a`);
    const { whole, per } = units.recordset[0];
    if ((unitName && whole) || (!unitName && per)) {
      throw httpError(409, unitName ? "BOQs already check this activity as a whole line, so it can't change to per unit." : "BOQs already check this activity per unit, so it can't change to the whole line.");
    }
    await tx.request().input("a", sql.Int, activityId).input("u", sql.NVarChar(40), unitName).input("by", sql.NVarChar(200), actor(req))
      .query(`MERGE dbo.EngActivityCheckSetup AS t USING (SELECT @a AS ActivityId) s ON t.ActivityId = s.ActivityId
              WHEN MATCHED THEN UPDATE SET UnitName = @u, UpdatedBy = @by, UpdatedAt = SYSDATETIME()
              WHEN NOT MATCHED THEN INSERT (ActivityId, UnitName, UpdatedBy) VALUES (@a, @u, @by);`);
    if (unitName && per) {
      await tx.request().input("a", sql.Int, activityId).input("u", sql.NVarChar(40), unitName)
        .query(`UPDATE dbo.EngCheckUnit SET UnitLabel = CASE WHEN UnitType IS NULL THEN CONCAT(@u, ' ', UnitNo)
                  ELSE LEFT(CONCAT(UnitType, N' · ', @u, ' ', TypeNo), 200) END WHERE ActivityId = @a AND UnitNo > 0`);
    }
    await tx.request().input("a", sql.Int, activityId)
      .query(`DELETE FROM dbo.EngActivityCheck WHERE ActivityId = @a${ids.length ? ` AND CheckTypeId NOT IN (${ids.join(",")})` : ""}`);
    for (let i = 0; i < ids.length; i++) {
      await tx.request().input("a", sql.Int, activityId).input("t", sql.Int, ids[i]).input("s", sql.Int, i + 1).input("by", sql.NVarChar(200), actor(req))
        .query(`UPDATE dbo.EngActivityCheck SET SortOrder = @s WHERE ActivityId = @a AND CheckTypeId = @t;
                IF @@ROWCOUNT = 0 INSERT INTO dbo.EngActivityCheck (ActivityId, CheckTypeId, SortOrder, CreatedBy) VALUES (@a, @t, @s, @by);`);
    }
    await tx.commit();
    res.json({ message: "Checks saved" });
  } catch (err) {
    await tx.rollback().catch(() => {});
    fail(res, err, "PUT /activity/:id");
  }
});

// ── Work Types: the types an activity's BOQ line is broken down into (migration 796) ─────────────────────────────────
const WORK_TYPE_PAGE = "engineering-work-types";
const workTypeRow = (r) => ({
  id: r.Id, activityId: r.ActivityId, activityName: r.ActivityName ?? null, name: r.Name,
  description: r.Description, isActive: !!r.IsActive,
});
const workTypeBody = (req) => ({
  activityId: toId(req.body?.activityId),
  name: String(req.body?.name ?? "").trim().slice(0, 120),
  description: String(req.body?.description ?? "").trim().slice(0, 300) || null,
  isActive: req.body?.isActive !== false,
});

// GET /work-types[?activityId=] — every type (the master), or one activity's (the BOQ breakdown picker).
router.get("/work-types", async (req, res) => {
  try {
    const activityId = toId(req.query.activityId);
    const r = await getPool().request().input("a", sql.Int, activityId).query(`
      SELECT w.*, am.activity_name AS ActivityName FROM dbo.EngWorkType w
      LEFT JOIN dbo.EngineeringActivityMaster am ON am.id = w.ActivityId
      WHERE (@a IS NULL OR w.ActivityId = @a) ORDER BY am.activity_name, w.Name`);
    res.json(r.recordset.map(workTypeRow));
  } catch (err) {
    fail(res, err, "GET /work-types");
  }
});

const saveWorkType = (mode) => async (req, res) => {
  const b = workTypeBody(req);
  const id = mode === "edit" ? toId(req.params.workTypeId) : null;
  if (mode === "edit" && !id) return res.status(400).json({ error: "Invalid type" });
  if (!b.activityId) return res.status(400).json({ error: "Pick the activity." });
  if (!b.name) return res.status(400).json({ error: "Give the type a name." });
  try {
    const pool = getPool();
    const act = await pool.request().input("a", sql.Int, b.activityId).query("SELECT activity_type FROM dbo.EngineeringActivityMaster WHERE id = @a");
    if (act.recordset[0]?.activity_type !== 1) return res.status(400).json({ error: "That activity doesn't exist." });
    const q = pool.request().input("id", sql.Int, id).input("a", sql.Int, b.activityId).input("n", sql.NVarChar(120), b.name)
      .input("d", sql.NVarChar(300), b.description).input("on", sql.Bit, b.isActive).input("by", sql.NVarChar(200), actor(req));
    const r = await q.query(mode === "edit"
      ? "UPDATE dbo.EngWorkType SET ActivityId = @a, Name = @n, Description = @d, IsActive = @on, UpdatedAt = SYSDATETIME() WHERE Id = @id; SELECT @@ROWCOUNT AS n"
      : "INSERT INTO dbo.EngWorkType (ActivityId, Name, Description, IsActive, CreatedBy) VALUES (@a, @n, @d, @on, @by); SELECT 1 AS n");
    if (!r.recordset[0]?.n) return res.status(404).json({ error: "Type not found" });
    res.json({ message: "Type saved" });
  } catch (err) {
    if (err.number === 2627 || err.number === 2601) return res.status(409).json({ error: "That activity already has a type with this name." });
    fail(res, err, `${mode === "edit" ? "PUT" : "POST"} /work-types`);
  }
};
router.post("/work-types", requirePageRight(WORK_TYPE_PAGE, "create"), saveWorkType("create"));
router.put("/work-types/:workTypeId", requirePageRight(WORK_TYPE_PAGE, "edit"), saveWorkType("edit"));
// Saved BOQs keep the type's name, so a type can always be removed.
router.delete("/work-types/:workTypeId", requirePageRight(WORK_TYPE_PAGE, "delete"), async (req, res) => {
  const id = toId(req.params.workTypeId);
  if (!id) return res.status(400).json({ error: "Invalid type" });
  try {
    await getPool().request().input("id", sql.Int, id).query("DELETE FROM dbo.EngWorkType WHERE Id = @id");
    res.json({ message: "Type deleted" });
  } catch (err) {
    fail(res, err, "DELETE /work-types/:id");
  }
});

// ── BOQ lines and their units ────────────────────────────────────────────────────────────────────────────────────────
const boqLabel = "COALESCE(b.DocNo, b.BoqNo, CONCAT('BOQ#', b.BoqID))";

// GET /boqs — approved BOQs with at least one line whose activity has checks, and each such line's progress.
router.get("/boqs", requirePageRight(PAGE, "view"), async (req, res) => {
  try {
    const projectId = toId(req.query.projectId);
    const r = await getPool().request().input("p", sql.Int, projectId).query(`
      WITH lines AS (
        SELECT ba.BoqID, TRY_CAST(ba.ActivityId AS INT) AS ActivityId, MAX(ba.ActivityName) AS ActivityName,
               SUM(COALESCE(ba.Area, ba.Quantity)) AS Quantity, MAX(ba.UomName) AS UomName, MIN(ba.SortOrder) AS SortOrder
        FROM dbo.BoqActivities ba
        WHERE TRY_CAST(ba.ActivityId AS INT) IN (SELECT ActivityId FROM dbo.EngActivityCheck)
        GROUP BY ba.BoqID, TRY_CAST(ba.ActivityId AS INT)
      )
      SELECT b.BoqID, ${boqLabel} AS BoqNo, b.BoqDate, b.ProjectId, pr.name AS ProjectName, blk.BlockName, b.FloorNo,
             l.ActivityId, l.ActivityName, l.Quantity, l.UomName, s.UnitName,
             (SELECT COUNT(*) FROM dbo.EngActivityCheck ac WHERE ac.ActivityId = l.ActivityId) AS CheckTypes,
             (SELECT COUNT(*) FROM dbo.EngCheckUnit u WHERE u.BoqID = b.BoqID AND u.ActivityId = l.ActivityId) AS Units,
             (SELECT COUNT(*) FROM dbo.EngCheck c JOIN dbo.EngCheckUnit u ON u.Id = c.UnitId
               WHERE u.BoqID = b.BoqID AND u.ActivityId = l.ActivityId AND c.Status = 'Approved') AS Approved,
             (SELECT COUNT(*) FROM dbo.EngCheck c JOIN dbo.EngCheckUnit u ON u.Id = c.UnitId
               WHERE u.BoqID = b.BoqID AND u.ActivityId = l.ActivityId AND c.Status = 'Pending') AS Pending,
             (SELECT COUNT(*) FROM dbo.EngCheck c JOIN dbo.EngCheckUnit u ON u.Id = c.UnitId
               WHERE u.BoqID = b.BoqID AND u.ActivityId = l.ActivityId AND c.Status = 'Rejected') AS Rejected
      FROM lines l
      JOIN dbo.BOQ b ON b.BoqID = l.BoqID
      LEFT JOIN dbo.enterprise pr ON pr.id = b.ProjectId
      LEFT JOIN dbo.BlockMaster blk ON blk.Id = b.BlockId
      LEFT JOIN dbo.EngActivityCheckSetup s ON s.ActivityId = l.ActivityId
      WHERE b.Status = 'Approved' AND (@p IS NULL OR b.ProjectId = @p)${projectPredicate(req.projectScope, "b.ProjectId")}
      ORDER BY b.BoqID DESC, l.SortOrder`);
    const boqs = new Map();
    for (const row of r.recordset) {
      if (!boqs.has(row.BoqID)) {
        boqs.set(row.BoqID, { boqId: row.BoqID, boqNo: row.BoqNo, boqDate: row.BoqDate, projectId: row.ProjectId, projectName: row.ProjectName, blockName: row.BlockName, floorNo: row.FloorNo, lines: [] });
      }
      boqs.get(row.BoqID).lines.push({
        activityId: row.ActivityId,
        activityName: row.ActivityName,
        quantity: Number(row.Quantity) || 0,
        uom: row.UomName,
        unitName: row.UnitName,
        checkTypes: row.CheckTypes,
        units: row.Units,
        approved: row.Approved,
        pending: row.Pending,
        rejected: row.Rejected,
      });
    }
    res.json([...boqs.values()]);
  } catch (err) {
    fail(res, err, "GET /boqs");
  }
});

// The BOQ and its line for one activity; 404 when the BOQ has no such line. An activity line is sized by its Area (the
// form saves Quantity as 1), older lines by Quantity. breakdown: the line's types and how many of each, in BOQ order.
async function readLine(executor, boqId, activityId) {
  const r = await executor.request().input("b", sql.Int, boqId).input("a", sql.NVarChar(100), String(activityId)).query(`
    SELECT b.BoqID, ${boqLabel} AS BoqNo, b.BoqDate, b.Status, b.ProjectId, pr.name AS ProjectName, b.BlockId, blk.BlockName, b.FloorNo,
           (SELECT MAX(ActivityName) FROM dbo.BoqActivities WHERE BoqID = b.BoqID AND ActivityId = @a) AS ActivityName,
           (SELECT SUM(COALESCE(Area, Quantity)) FROM dbo.BoqActivities WHERE BoqID = b.BoqID AND ActivityId = @a) AS Quantity,
           (SELECT MAX(UomName) FROM dbo.BoqActivities WHERE BoqID = b.BoqID AND ActivityId = @a) AS UomName,
           (SELECT COUNT(*) FROM dbo.BoqActivities WHERE BoqID = b.BoqID AND ActivityId = @a) AS LineCount
    FROM dbo.BOQ b LEFT JOIN dbo.enterprise pr ON pr.id = b.ProjectId LEFT JOIN dbo.BlockMaster blk ON blk.Id = b.BlockId
    WHERE b.BoqID = @b`);
  const row = r.recordset[0];
  if (!row) throw httpError(404, "BOQ not found");
  if (!row.LineCount) throw httpError(404, "This BOQ has no line for that activity.");
  const bd = await executor.request().input("b", sql.Int, boqId).input("a", sql.NVarChar(100), String(activityId))
    .query("SELECT Breakdown FROM dbo.BoqActivities WHERE BoqID = @b AND ActivityId = @a AND Breakdown IS NOT NULL ORDER BY SortOrder");
  // The same type on two lines adds up.
  const types = new Map();
  for (const { Breakdown } of bd.recordset) {
    for (const t of parseList(Breakdown)) {
      const type = String(t?.type ?? "").trim().slice(0, 120);
      const count = Math.floor(Number(t?.count));
      if (type && count > 0) types.set(type, (types.get(type) || 0) + count);
    }
  }
  row.breakdown = [...types].map(([type, count]) => ({ type, count }));
  return row;
}

// UOMs that count things, so a line's quantity in one is a number of units.
const COUNT_UOM = /^(no|nos|number|numbers|each|ea|pc|pcs|piece|pieces|unit|units|qty)\.?$/i;

const typedLabel = (type, unitName, n) => `${type} · ${unitName || "No."} ${n}`.slice(0, 200);

// A line broken down by type: one unit per number of each type ("Pile 600 dia · Pile 1" …). Units the breakdown no
// longer has are dropped unless they've been used (those stay, marked as beyond the BOQ).
async function ensureTypedUnits(pool, line, activityId, unitName) {
  const total = line.breakdown.reduce((s, t) => s + t.count, 0);
  if (total > MAX_UNITS) return `The breakdown adds up to ${total} — at most ${MAX_UNITS} are made from one line.`;
  const existing = await pool.request().input("b", sql.Int, line.BoqID).input("a", sql.Int, activityId).query(`
    SELECT u.Id, u.UnitNo, u.UnitType, u.TypeNo,
           CASE WHEN EXISTS (SELECT 1 FROM dbo.EngCheck c WHERE c.UnitId = u.Id)
                  OR EXISTS (SELECT 1 FROM dbo.EngCheckMaterial m WHERE m.UnitId = u.Id) THEN 1 ELSE 0 END AS Used
    FROM dbo.EngCheckUnit u WHERE u.BoqID = @b AND u.ActivityId = @a`);
  const have = new Set(existing.recordset.filter((u) => u.UnitType != null).map((u) => `${u.UnitType}\u0000${u.TypeNo}`));
  const wanted = new Set();
  let next = existing.recordset.reduce((m, u) => Math.max(m, u.UnitNo), 0);
  try {
    for (const { type, count } of line.breakdown) {
      for (let n = 1; n <= count; n++) {
        const key = `${type}\u0000${n}`;
        wanted.add(key);
        if (have.has(key)) continue;
        next += 1;
        await pool.request().input("b", sql.Int, line.BoqID).input("a", sql.Int, activityId).input("no", sql.Int, next)
          .input("t", sql.NVarChar(120), type).input("n", sql.Int, n).input("l", sql.NVarChar(200), typedLabel(type, unitName, n))
          .query("INSERT INTO dbo.EngCheckUnit (BoqID, ActivityId, UnitNo, UnitType, TypeNo, UnitLabel) VALUES (@b, @a, @no, @t, @n, @l)");
      }
    }
    const drop = existing.recordset.filter((u) => !u.Used && !(u.UnitType != null && wanted.has(`${u.UnitType}\u0000${u.TypeNo}`))).map((u) => u.Id);
    if (drop.length) await pool.request().query(`DELETE FROM dbo.EngCheckUnit WHERE Id IN (${drop.map(Number).join(",")})`);
  } catch (err) {
    if (err.number !== 2627 && err.number !== 2601) throw err; // two people opened the line at once — the other made them
  }
  return null;
}

// Creates the line's units (one per whole unit of quantity, or one for the whole line) and removes extra ones that were
// never used. Returns a note when the quantity can't be turned into units.
async function ensureUnits(pool, line, activityId, unitName) {
  if (line.Status !== "Approved") return null;
  // A breakdown splits the line only when the activity is checked per unit; checked once for the whole line, it stays
  // one unit (the code below makes it and drops typed units nobody has used).
  if (line.breakdown.length && unitName) return ensureTypedUnits(pool, line, activityId, unitName);
  // Without a breakdown only a count can become units: an area or a volume says nothing about how many there are.
  if (unitName && !COUNT_UOM.test(String(line.UomName || "").trim())) {
    return `This line is measured in ${line.UomName || "an area"}, not in numbers. Break it down by type in the BOQ (types from Engineering → Work Types) to check it ${unitName.toLowerCase()} by ${unitName.toLowerCase()}.`;
  }
  const qty = Number(line.Quantity) || 0;
  let count;
  if (!unitName) count = 0;
  else {
    count = Math.floor(qty + 1e-9);
    if (count < 1) return `The BOQ quantity (${qty} ${line.UomName || ""}) is under one ${unitName.toLowerCase()}, so no units were made.`;
    if (count > MAX_UNITS) return `The BOQ quantity is ${qty} ${line.UomName || ""} — that would be ${count} ${unitName.toLowerCase()}s; at most ${MAX_UNITS} are made from one line. Check the line's unit in the BOQ.`;
  }
  const req = () => pool.request().input("b", sql.Int, line.BoqID).input("a", sql.Int, activityId).input("n", sql.Int, count).input("u", sql.NVarChar(40), unitName);
  try {
    if (count === 0) {
      await req().query(`IF NOT EXISTS (SELECT 1 FROM dbo.EngCheckUnit WHERE BoqID = @b AND ActivityId = @a AND UnitNo = 0)
                         INSERT INTO dbo.EngCheckUnit (BoqID, ActivityId, UnitNo, UnitLabel) VALUES (@b, @a, 0, N'Whole line')`);
    } else {
      await req().query(`
        WITH nums AS (SELECT TOP (@n) ROW_NUMBER() OVER (ORDER BY (SELECT NULL)) AS n FROM sys.all_objects a CROSS JOIN sys.all_objects b2)
        INSERT INTO dbo.EngCheckUnit (BoqID, ActivityId, UnitNo, UnitLabel)
        SELECT @b, @a, n, CONCAT(@u, ' ', n) FROM nums
        WHERE NOT EXISTS (SELECT 1 FROM dbo.EngCheckUnit x WHERE x.BoqID = @b AND x.ActivityId = @a AND x.UnitNo = nums.n)`);
    }
    // A lowered quantity (or a breakdown taken off): drop the extra units nobody has touched (used ones stay, marked
    // as beyond the BOQ).
    await req().query(`
      DELETE u FROM dbo.EngCheckUnit u
      WHERE u.BoqID = @b AND u.ActivityId = @a AND (u.UnitNo > @n OR u.UnitType IS NOT NULL OR (@n > 0 AND u.UnitNo = 0))
        AND NOT EXISTS (SELECT 1 FROM dbo.EngCheck c WHERE c.UnitId = u.Id)
        AND NOT EXISTS (SELECT 1 FROM dbo.EngCheckMaterial m WHERE m.UnitId = u.Id)`);
  } catch (err) {
    if (err.number !== 2627 && err.number !== 2601) throw err; // two people opened the line at once — the other made them
  }
  return null;
}

router.get("/boq/:boqId/line/:activityId", requirePageRight(PAGE, "view"), async (req, res) => {
  const boqId = toId(req.params.boqId);
  const activityId = toId(req.params.activityId);
  if (!boqId || !activityId) return res.status(400).json({ error: "Invalid BOQ or activity" });
  try {
    const pool = getPool();
    const line = await readLine(pool, boqId, activityId);
    const template = await readTemplate(pool, activityId);
    const note = template.checks.length ? await ensureUnits(pool, line, activityId, template.unitName) : null;
    const r = await pool.request().input("b", sql.Int, boqId).input("a", sql.Int, activityId).query(`
      SELECT u.Id, u.UnitNo, u.UnitLabel, u.UnitType, u.TypeNo,
             (SELECT COUNT(*) FROM dbo.EngCheckMaterial m WHERE m.UnitId = u.Id) AS MaterialCount
      FROM dbo.EngCheckUnit u WHERE u.BoqID = @b AND u.ActivityId = @a ORDER BY u.UnitNo;
      SELECT c.Id, c.UnitId, c.CheckTypeId, c.Status, c.Outcome, c.CheckDate,
             (SELECT COUNT(*) FROM dbo.EngCheckFile f WHERE f.CheckId = c.Id) AS FileCount
      FROM dbo.EngCheck c JOIN dbo.EngCheckUnit u ON u.Id = c.UnitId WHERE u.BoqID = @b AND u.ActivityId = @a;`);
    const checksByUnit = new Map();
    for (const c of r.recordsets[1]) {
      if (!checksByUnit.has(c.UnitId)) checksByUnit.set(c.UnitId, {});
      checksByUnit.get(c.UnitId)[c.CheckTypeId] = { id: c.Id, status: c.Status, outcome: c.Outcome, checkDate: c.CheckDate, fileCount: c.FileCount };
    }
    const qty = Math.floor((Number(line.Quantity) || 0) + 1e-9);
    // Broken down: units in breakdown order, type by type, then any left over from before. Otherwise by number.
    const typeOrder = new Map(line.breakdown.map((t, i) => [t.type, i]));
    const countOf = new Map(line.breakdown.map((t) => [t.type, t.count]));
    const typed = line.breakdown.length > 0 && !!template.unitName;
    const beyond = (u) => typed
      ? !(u.UnitType != null && u.TypeNo <= (countOf.get(u.UnitType) || 0))
      : (!!template.unitName && u.UnitNo > qty) || (!template.unitName && u.UnitType != null);
    const rank = (u) => (u.UnitType != null && typeOrder.has(u.UnitType) ? typeOrder.get(u.UnitType) : typeOrder.size);
    const unitRows = typed
      ? [...r.recordsets[0]].sort((x, y) => rank(x) - rank(y) || (x.TypeNo ?? x.UnitNo) - (y.TypeNo ?? y.UnitNo))
      : r.recordsets[0];
    res.json({
      boq: { boqId: line.BoqID, boqNo: line.BoqNo, boqDate: line.BoqDate, status: line.Status, projectId: line.ProjectId, projectName: line.ProjectName, blockName: line.BlockName, floorNo: line.FloorNo },
      line: { activityId, activityName: line.ActivityName, quantity: Number(line.Quantity) || 0, uom: line.UomName, unitName: template.unitName, breakdown: line.breakdown },
      checks: template.checks,
      units: unitRows.map((u) => ({
        id: u.Id,
        unitNo: u.UnitNo,
        label: u.UnitLabel,
        type: u.UnitType,
        typeNo: u.TypeNo,
        beyondBoq: beyond(u),
        materialCount: u.MaterialCount,
        checks: checksByUnit.get(u.Id) || {},
      })),
      note: line.Status !== "Approved" ? "This BOQ isn't approved, so its checks can't be started." : note,
    });
  } catch (err) {
    fail(res, err, "GET /boq/:id/line/:a");
  }
});

// ── One check ────────────────────────────────────────────────────────────────────────────────────────────────────────
// Everything a check's rules need: the unit, its BOQ, the activity's checks in order and this check's place in them.
async function readContext(executor, unitId, checkTypeId) {
  const r = await executor.request().input("u", sql.Int, unitId).query(`
    SELECT u.Id, u.BoqID, u.ActivityId, u.UnitLabel, b.Status AS BoqStatus, b.ProjectId
    FROM dbo.EngCheckUnit u JOIN dbo.BOQ b ON b.BoqID = u.BoqID WHERE u.Id = @u`);
  const unit = r.recordset[0];
  if (!unit) throw httpError(404, "Unit not found");
  const template = await readTemplate(executor, unit.ActivityId);
  const index = template.checks.findIndex((c) => c.checkTypeId === checkTypeId);
  if (index < 0) throw httpError(400, "That check isn't set for this activity.");
  return { unit, template, index, type: template.checks[index], prev: index > 0 ? template.checks[index - 1] : null };
}

// The check before this one must be approved for the same unit.
async function assertPrevApproved(executor, ctx) {
  if (!ctx.prev) return;
  const r = await executor.request().input("u", sql.Int, ctx.unit.Id).input("t", sql.Int, ctx.prev.checkTypeId)
    .query("SELECT Status FROM dbo.EngCheck WHERE UnitId = @u AND CheckTypeId = @t");
  if (r.recordset[0]?.Status !== "Approved") throw httpError(409, `${ctx.prev.name} has to be approved for ${ctx.unit.UnitLabel} first.`);
}

// Keeps only the type's own readings, each in its own shape; throws a 400 for a value of the wrong shape.
function cleanValues(fields, raw) {
  const values = parseObj(raw);
  const out = {};
  for (const f of fields) {
    const v = values[f.key];
    if (v === undefined || v === null || v === "") continue;
    if (f.kind === "number") {
      const n = Number(v);
      if (!Number.isFinite(n)) throw httpError(400, `${f.label} must be a number.`);
      out[f.key] = n;
    } else if (f.kind === "date") {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(v))) throw httpError(400, `${f.label} must be a date.`);
      out[f.key] = String(v);
    } else if (f.kind === "choice") {
      if (!(f.options || []).includes(String(v))) throw httpError(400, `${f.label}: pick one of the choices.`);
      out[f.key] = String(v);
    } else if (f.kind === "passfail") {
      if (v !== "Pass" && v !== "Fail") throw httpError(400, `${f.label} must be Pass or Fail.`);
      out[f.key] = v;
    } else {
      out[f.key] = String(v).slice(0, 500);
    }
  }
  return out;
}

const validDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || "")) && !Number.isNaN(Date.parse(v));

async function readCheck(executor, id, { lock = false } = {}) {
  const r = await executor.request().input("id", sql.Int, id)
    .query(`SELECT * FROM dbo.EngCheck ${lock ? "WITH (UPDLOCK, HOLDLOCK)" : ""} WHERE Id = @id`);
  if (!r.recordset[0]) throw httpError(404, "Check not found");
  return r.recordset[0];
}

const editable = (status) => status === "Draft" || status === "Rejected";

router.get("/checks/:checkId", requirePageRight(PAGE, "view"), async (req, res) => {
  const id = toId(req.params.checkId);
  if (!id) return res.status(400).json({ error: "Invalid id" });
  try {
    const pool = getPool();
    const c = await readCheck(pool, id);
    const r = await pool.request().input("id", sql.Int, id).query(`
      SELECT Id, SlotKey, FileName, MimeType, SizeBytes, UploadedBy, UploadedAt FROM dbo.EngCheckFile WHERE CheckId = @id ORDER BY Id;
      SELECT Level, ApproverEmail, ActionStatus, Note, ActionAt FROM dbo.ApprovalAuditLog
      WHERE TableName = 'EngCheck' AND RecordId = @id ORDER BY ActionAt, Id;
      SELECT BoqID, ActivityId FROM dbo.EngCheckUnit WHERE Id = (SELECT UnitId FROM dbo.EngCheck WHERE Id = @id);`);
    res.json({
      id: c.Id,
      unitId: c.UnitId,
      checkTypeId: c.CheckTypeId,
      boqId: r.recordsets[2][0]?.BoqID ?? null,
      activityId: r.recordsets[2][0]?.ActivityId ?? null,
      values: parseObj(c.ValuesJson),
      checkDate: c.CheckDate,
      remarks: c.Remarks,
      status: c.Status,
      outcome: c.Outcome,
      createdBy: c.CreatedBy,
      createdAt: c.CreatedAt,
      updatedBy: c.UpdatedBy,
      updatedAt: c.UpdatedAt,
      files: r.recordsets[0].map((f) => ({ id: f.Id, slotKey: f.SlotKey, fileName: f.FileName, mimeType: f.MimeType, size: f.SizeBytes, uploadedBy: f.UploadedBy, uploadedAt: f.UploadedAt })),
      history: r.recordsets[1].map((h) => ({ level: h.Level, by: h.ApproverEmail, status: h.ActionStatus, note: h.Note, at: h.ActionAt })),
    });
  } catch (err) {
    fail(res, err, "GET /checks/:id");
  }
});

// POST /checks — start a check: { unitId, checkTypeId, checkDate, values, remarks }. Saved as a draft.
router.post("/checks", requirePageRight(PAGE, "create"), async (req, res) => {
  const unitId = toId(req.body?.unitId);
  const checkTypeId = toId(req.body?.checkTypeId);
  if (!unitId || !checkTypeId) return res.status(400).json({ error: "unitId and checkTypeId are required" });
  if (!validDate(req.body?.checkDate)) return res.status(400).json({ error: "Give the check date." });
  try {
    const pool = getPool();
    const ctx = await readContext(pool, unitId, checkTypeId);
    if (!projectAllowed(req.projectScope, ctx.unit.ProjectId)) return res.status(403).json({ error: "You don't have access to this project." });
    if (ctx.unit.BoqStatus !== "Approved") throw httpError(409, "The BOQ isn't approved, so its checks can't be started.");
    if (!ctx.type.isActive) throw httpError(409, `${ctx.type.name} is inactive in Check Master.`);
    await assertPrevApproved(pool, ctx);
    const values = cleanValues(ctx.type.fields, req.body.values);
    const r = await pool.request()
      .input("u", sql.Int, unitId).input("t", sql.Int, checkTypeId)
      .input("v", sql.NVarChar(sql.MAX), JSON.stringify(values))
      .input("d", sql.Date, req.body.checkDate)
      .input("rm", sql.NVarChar(1000), req.body.remarks ? String(req.body.remarks).slice(0, 1000) : null)
      .input("by", sql.NVarChar(200), actor(req))
      .query(`IF EXISTS (SELECT 1 FROM dbo.EngCheck WHERE UnitId = @u AND CheckTypeId = @t) SELECT CAST(NULL AS INT) AS Id
              ELSE INSERT INTO dbo.EngCheck (UnitId, CheckTypeId, ValuesJson, CheckDate, Remarks, CreatedBy)
                   OUTPUT INSERTED.Id VALUES (@u, @t, @v, @d, @rm, @by)`);
    const id = r.recordset[0]?.Id;
    if (!id) return res.status(409).json({ error: `${ctx.type.name} has already been started for ${ctx.unit.UnitLabel}.` });
    res.status(201).json({ id, message: "Check saved as draft" });
  } catch (err) {
    fail(res, err, "POST /checks");
  }
});

router.put("/checks/:checkId", requirePageRight(PAGE, "edit"), async (req, res) => {
  const id = toId(req.params.checkId);
  if (!id) return res.status(400).json({ error: "Invalid id" });
  if (!validDate(req.body?.checkDate)) return res.status(400).json({ error: "Give the check date." });
  try {
    const pool = getPool();
    const c = await readCheck(pool, id);
    if (!editable(c.Status)) throw httpError(409, `A ${c.Status.toLowerCase()} check can't be changed.`);
    const ctx = await readContext(pool, c.UnitId, c.CheckTypeId);
    const values = cleanValues(ctx.type.fields, req.body.values);
    await pool.request().input("id", sql.Int, id)
      .input("v", sql.NVarChar(sql.MAX), JSON.stringify(values))
      .input("d", sql.Date, req.body.checkDate)
      .input("rm", sql.NVarChar(1000), req.body.remarks ? String(req.body.remarks).slice(0, 1000) : null)
      .input("by", sql.NVarChar(200), actor(req))
      .query(`UPDATE dbo.EngCheck SET ValuesJson = @v, CheckDate = @d, Remarks = @rm, UpdatedBy = @by, UpdatedAt = SYSDATETIME()
              WHERE Id = @id AND Status IN ('Draft', 'Rejected')`);
    res.json({ message: "Check saved" });
  } catch (err) {
    fail(res, err, "PUT /checks/:id");
  }
});

router.delete("/checks/:checkId", requirePageRight(PAGE, "delete"), async (req, res) => {
  const id = toId(req.params.checkId);
  if (!id) return res.status(400).json({ error: "Invalid id" });
  try {
    const r = await getPool().request().input("id", sql.Int, id)
      .query("DELETE FROM dbo.EngCheck OUTPUT DELETED.Id WHERE Id = @id AND Status = 'Draft'");
    if (!r.recordset.length) return res.status(409).json({ error: "Only a draft check can be deleted." });
    res.json({ message: "Draft deleted" });
  } catch (err) {
    fail(res, err, "DELETE /checks/:id");
  }
});

// ── Files ────────────────────────────────────────────────────────────────────────────────────────────────────────────
router.post("/checks/:checkId/files", requirePageRight(PAGE, "edit"), (req, res, next) => {
  upload.single("file")(req, res, (err) => {
    if (err) return res.status(400).json({ error: err.code === "LIMIT_FILE_SIZE" ? "The file is over 10 MB." : err.message });
    next();
  });
}, async (req, res) => {
  const id = toId(req.params.checkId);
  if (!id) return res.status(400).json({ error: "Invalid id" });
  const file = req.file;
  if (!file) return res.status(400).json({ error: "Choose a file." });
  try {
    const pool = getPool();
    const c = await readCheck(pool, id);
    if (!editable(c.Status)) throw httpError(409, `Files can't be added to a ${c.Status.toLowerCase()} check.`);
    const ctx = await readContext(pool, c.UnitId, c.CheckTypeId);
    const slot = ctx.type.files.find((f) => f.key === String(req.body?.slotKey || ""));
    if (!slot) throw httpError(400, "That file isn't asked for by this check.");
    if (slot.accept === "image" ? !/^image\//i.test(file.mimetype) : !DOC_MIME.test(file.mimetype)) {
      throw httpError(400, slot.accept === "image" ? `${slot.label} must be an image.` : "Upload an image, PDF, Word or Excel file.");
    }
    const n = await pool.request().input("id", sql.Int, id).input("s", sql.NVarChar(40), slot.key)
      .query("SELECT COUNT(*) AS n FROM dbo.EngCheckFile WHERE CheckId = @id AND SlotKey = @s");
    if (n.recordset[0].n >= MAX_FILES_PER_SLOT) throw httpError(409, `${slot.label} already has ${MAX_FILES_PER_SLOT} files.`);
    const r = await pool.request().input("id", sql.Int, id).input("s", sql.NVarChar(40), slot.key)
      .input("name", sql.NVarChar(255), String(file.originalname || "file").slice(0, 255))
      .input("mime", sql.NVarChar(100), file.mimetype)
      .input("size", sql.Int, file.size)
      .input("data", sql.VarBinary(sql.MAX), file.buffer)
      .input("by", sql.NVarChar(200), actor(req))
      .query(`INSERT INTO dbo.EngCheckFile (CheckId, SlotKey, FileName, MimeType, SizeBytes, FileData, UploadedBy)
              OUTPUT INSERTED.Id VALUES (@id, @s, @name, @mime, @size, @data, @by)`);
    res.status(201).json({ id: r.recordset[0].Id, message: "File added" });
  } catch (err) {
    fail(res, err, "POST /checks/:id/files");
  }
});

router.get("/files/:fileId", requirePageRight(PAGE, "view"), async (req, res) => {
  const id = toId(req.params.fileId);
  if (!id) return res.status(400).json({ error: "Invalid id" });
  try {
    const r = await getPool().request().input("id", sql.Int, id).query("SELECT FileName, MimeType, FileData FROM dbo.EngCheckFile WHERE Id = @id");
    const f = r.recordset[0];
    if (!f) return res.status(404).json({ error: "File not found" });
    res.setHeader("Content-Type", f.MimeType);
    res.setHeader("Content-Disposition", `inline; filename="${encodeURIComponent(f.FileName)}"`);
    res.setHeader("Cache-Control", "private, max-age=300");
    res.send(f.FileData);
  } catch (err) {
    fail(res, err, "GET /files/:id");
  }
});

router.delete("/files/:fileId", requirePageRight(PAGE, "edit"), async (req, res) => {
  const id = toId(req.params.fileId);
  if (!id) return res.status(400).json({ error: "Invalid id" });
  try {
    const r = await getPool().request().input("id", sql.Int, id).query(`
      DELETE f OUTPUT DELETED.Id FROM dbo.EngCheckFile f JOIN dbo.EngCheck c ON c.Id = f.CheckId
      WHERE f.Id = @id AND c.Status IN ('Draft', 'Rejected')`);
    if (!r.recordset.length) return res.status(409).json({ error: "Files can only be removed while the check is a draft or sent back." });
    res.json({ message: "File removed" });
  } catch (err) {
    fail(res, err, "DELETE /files/:id");
  }
});

// ── Approval ─────────────────────────────────────────────────────────────────────────────────────────────────────────
// Submit: every required reading filled, every required file uploaded, the check before approved.
router.put("/checks/:checkId/submit", requirePageRight(PAGE, "edit"), async (req, res) => {
  const id = toId(req.params.checkId);
  if (!id) return res.status(400).json({ error: "Invalid id" });
  try {
    const email = requireUserEmail(req, res);
    if (!email) return;
    const result = await transition(MODULE, id, "Pending", email, req.user?.role, req.body?.note || null, userIdOf(req), null, null, async (tx) => {
      const c = await readCheck(tx, id);
      const ctx = await readContext(tx, c.UnitId, c.CheckTypeId);
      const values = parseObj(c.ValuesJson);
      const missing = ctx.type.fields.filter((f) => f.required && (values[f.key] === undefined || values[f.key] === "")).map((f) => f.label);
      const counts = await tx.request().input("id", sql.Int, id).query("SELECT SlotKey, COUNT(*) AS n FROM dbo.EngCheckFile WHERE CheckId = @id GROUP BY SlotKey");
      const have = new Map(counts.recordset.map((x) => [x.SlotKey, x.n]));
      missing.push(...ctx.type.files.filter((f) => f.required && !have.get(f.key)).map((f) => f.label));
      if (missing.length) throw httpError(400, `Fill in before submitting: ${missing.join(", ")}.`);
      await assertPrevApproved(tx, ctx);
      await tx.request().input("id", sql.Int, id).input("by", sql.NVarChar(200), email)
        .query("UPDATE dbo.EngCheck SET Outcome = NULL, UpdatedBy = @by, UpdatedAt = SYSDATETIME() WHERE Id = @id");
    });
    res.json({ message: "Sent for approval", ...result });
  } catch (err) {
    const status = err.status || (/not authorized/i.test(err.message) ? 403 : 400);
    res.status(status).json({ error: err.message });
  }
});

router.put("/:checkId/approve", async (req, res) => {
  const id = toId(req.params.checkId);
  if (!id) return res.status(400).json({ error: "Invalid id" });
  try {
    const email = requireUserEmail(req, res);
    if (!email) return;
    const result = await transition(MODULE, id, "Approved", email, req.user?.role, req.body?.note || null, userIdOf(req));
    res.json({ message: result?.newStatus === "Approved" ? "Check approved" : "Approved at your step", ...result });
  } catch (err) {
    res.status(/not authorized/i.test(err.message) ? 403 : 400).json({ error: err.message });
  }
});

// Reject (the check failed) and revision (sent back to be corrected) both return the check to the site to resubmit;
// Outcome keeps which one it was.
const sendBack = (outcome) => async (req, res) => {
  const id = toId(req.params.checkId);
  if (!id) return res.status(400).json({ error: "Invalid id" });
  const note = String(req.body?.note || req.body?.Remarks || "").trim();
  if (!note) return res.status(400).json({ error: outcome === "Revision" ? "Say what needs correcting." : "Give the reason for rejecting." });
  try {
    const email = requireUserEmail(req, res);
    if (!email) return;
    const result = await transition(MODULE, id, "Rejected", email, req.user?.role, note.slice(0, 500), userIdOf(req), null, null, null, async (tx) => {
      await tx.request().input("id", sql.Int, id).input("o", sql.NVarChar(20), outcome)
        .query("UPDATE dbo.EngCheck SET Outcome = @o WHERE Id = @id");
    });
    res.json({ message: outcome === "Revision" ? "Sent back for revision" : "Check rejected", ...result });
  } catch (err) {
    res.status(/not authorized/i.test(err.message) ? 403 : 400).json({ error: err.message });
  }
};
// The Approval Inbox's Reject sends `toStage`: "revision" sends the check back for correcting, anything else rejects it.
router.put("/:checkId/reject", (req, res) => sendBack(req.body?.toStage === "revision" ? "Revision" : "Rejected")(req, res));
router.put("/:checkId/revision", sendBack("Revision"));

// ── Material used per unit (reference only) ──────────────────────────────────────────────────────────────────────────
router.get("/units/:unitId/materials", requirePageRight(PAGE, "view"), async (req, res) => {
  const unitId = toId(req.params.unitId);
  if (!unitId) return res.status(400).json({ error: "Invalid id" });
  try {
    const pool = getPool();
    const u = await pool.request().input("u", sql.Int, unitId).query(`
      SELECT u.Id, u.BoqID, u.ActivityId, u.UnitLabel, b.ProjectId, b.BlockId, b.FloorNo
      FROM dbo.EngCheckUnit u JOIN dbo.BOQ b ON b.BoqID = u.BoqID WHERE u.Id = @u`);
    const unit = u.recordset[0];
    if (!unit) return res.status(404).json({ error: "Unit not found" });
    const r = await pool.request()
      .input("u", sql.Int, unitId).input("b", sql.Int, unit.BoqID).input("a", sql.NVarChar(100), String(unit.ActivityId))
      .input("p", sql.Int, unit.ProjectId).input("blk", sql.Int, unit.BlockId ?? null).input("f", sql.NVarChar(50), unit.FloorNo == null ? null : String(unit.FloorNo))
      .query(`
        SELECT m.Id, m.ItemId, m.ItemName, m.Uom, m.Quantity, m.IssueItemId, m.Remarks, m.CreatedBy, m.CreatedAt,
               COALESCE(mi.DocNo, mi.IssueNo) AS IssueNo, mi.Date AS IssueDate
        FROM dbo.EngCheckMaterial m
        LEFT JOIN dbo.MaterialIssueItems mii ON mii.IssueItemId = m.IssueItemId
        LEFT JOIN dbo.MaterialIssues mi ON mi.IssueId = mii.IssueId
        WHERE m.UnitId = @u ORDER BY m.Id;
        -- The BOQ's planned material for this activity, with what all its units have recorded so far.
        SELECT bi.ItemId, MAX(bi.ItemName) AS ItemName, MAX(bi.UomName) AS Uom, SUM(bi.Quantity) AS Planned,
               (SELECT ISNULL(SUM(m.Quantity), 0) FROM dbo.EngCheckMaterial m JOIN dbo.EngCheckUnit x ON x.Id = m.UnitId
                 WHERE x.BoqID = @b AND x.ActivityId = TRY_CAST(@a AS INT) AND m.ItemId = bi.ItemId) AS Recorded
        FROM dbo.BoqItems bi WHERE bi.BoqID = @b AND bi.ActivityId = @a AND bi.ItemId IS NOT NULL
        GROUP BY bi.ItemId ORDER BY MAX(bi.ItemName);
        -- Issue lines that can be referenced: approved issues of the project (and the BOQ's block / floor when set).
        SELECT TOP 200 mii.IssueItemId, mii.ItemId, mii.Quantity, mii.UOMCode AS Uom, COALESCE(mi.DocNo, mi.IssueNo) AS IssueNo, mi.Date AS IssueDate
        FROM dbo.MaterialIssueItems mii JOIN dbo.MaterialIssues mi ON mi.IssueId = mii.IssueId
        WHERE mi.ProjectId = @p AND mi.Status = 'Approved'
          AND (@blk IS NULL OR mi.BlockId IS NULL OR mi.BlockId = @blk)
          AND (@f IS NULL OR mi.FloorNo IS NULL OR CAST(mi.FloorNo AS NVARCHAR(50)) = @f)
          AND mii.ItemId IN (SELECT CAST(ItemId AS VARCHAR(100)) FROM dbo.BoqItems WHERE BoqID = @b AND ActivityId = @a)
        ORDER BY mi.Date DESC, mii.IssueItemId DESC;`);
    res.json({
      unit: { id: unit.Id, label: unit.UnitLabel },
      materials: r.recordsets[0].map((m) => ({ id: m.Id, itemId: m.ItemId, itemName: m.ItemName, uom: m.Uom, quantity: Number(m.Quantity), issueItemId: m.IssueItemId, issueNo: m.IssueNo, issueDate: m.IssueDate, remarks: m.Remarks, createdBy: m.CreatedBy, createdAt: m.CreatedAt })),
      planned: r.recordsets[1].map((p) => ({ itemId: p.ItemId, itemName: p.ItemName, uom: p.Uom, planned: Number(p.Planned) || 0, recorded: Number(p.Recorded) || 0 })),
      issues: r.recordsets[2].map((i) => ({ issueItemId: i.IssueItemId, itemId: String(i.ItemId).toLowerCase(), quantity: Number(i.Quantity), uom: i.Uom, issueNo: i.IssueNo, issueDate: i.IssueDate })),
    });
  } catch (err) {
    fail(res, err, "GET /units/:id/materials");
  }
});

// POST — { itemId, quantity, issueItemId?, remarks? }; the item must be one the BOQ plans for this activity.
router.post("/units/:unitId/materials", requirePageRight(PAGE, "create"), async (req, res) => {
  const unitId = toId(req.params.unitId);
  if (!unitId) return res.status(400).json({ error: "Invalid id" });
  const qty = Number(req.body?.quantity);
  if (!Number.isFinite(qty) || qty <= 0) return res.status(400).json({ error: "Give a quantity above 0." });
  const itemId = String(req.body?.itemId || "").trim();
  if (!itemId) return res.status(400).json({ error: "Pick the item." });
  const issueItemId = req.body?.issueItemId ? toId(req.body.issueItemId) : null;
  try {
    const pool = getPool();
    const u = await pool.request().input("u", sql.Int, unitId).query(`
      SELECT u.BoqID, u.ActivityId, b.ProjectId FROM dbo.EngCheckUnit u JOIN dbo.BOQ b ON b.BoqID = u.BoqID WHERE u.Id = @u`);
    const unit = u.recordset[0];
    if (!unit) return res.status(404).json({ error: "Unit not found" });
    const item = await pool.request().input("b", sql.Int, unit.BoqID).input("a", sql.NVarChar(100), String(unit.ActivityId)).input("i", sql.NVarChar(100), itemId)
      .query("SELECT TOP 1 ItemName, UomName FROM dbo.BoqItems WHERE BoqID = @b AND ActivityId = @a AND ItemId = @i");
    if (!item.recordset.length) return res.status(400).json({ error: "That item isn't in the BOQ for this activity." });
    if (issueItemId) {
      const iss = await pool.request().input("id", sql.Int, issueItemId).input("i", sql.NVarChar(100), itemId).input("p", sql.Int, unit.ProjectId).query(`
        SELECT 1 FROM dbo.MaterialIssueItems mii JOIN dbo.MaterialIssues mi ON mi.IssueId = mii.IssueId
        WHERE mii.IssueItemId = @id AND mi.ProjectId = @p AND LOWER(CAST(mii.ItemId AS NVARCHAR(100))) = LOWER(@i)`);
      if (!iss.recordset.length) return res.status(400).json({ error: "That issue line isn't for this item and project." });
    }
    const r = await pool.request().input("u", sql.Int, unitId).input("i", sql.NVarChar(100), itemId)
      .input("n", sql.NVarChar(255), item.recordset[0].ItemName || "Item").input("uom", sql.NVarChar(50), item.recordset[0].UomName || null)
      .input("q", sql.Decimal(18, 4), qty).input("iss", sql.Int, issueItemId)
      .input("rm", sql.NVarChar(500), req.body?.remarks ? String(req.body.remarks).slice(0, 500) : null)
      .input("by", sql.NVarChar(200), actor(req))
      .query(`INSERT INTO dbo.EngCheckMaterial (UnitId, ItemId, ItemName, Uom, Quantity, IssueItemId, Remarks, CreatedBy)
              OUTPUT INSERTED.Id VALUES (@u, @i, @n, @uom, @q, @iss, @rm, @by)`);
    res.status(201).json({ id: r.recordset[0].Id, message: "Material recorded" });
  } catch (err) {
    fail(res, err, "POST /units/:id/materials");
  }
});

router.delete("/materials/:materialId", requirePageRight(PAGE, "delete"), async (req, res) => {
  const id = toId(req.params.materialId);
  if (!id) return res.status(400).json({ error: "Invalid id" });
  try {
    const r = await getPool().request().input("id", sql.Int, id).query("DELETE FROM dbo.EngCheckMaterial OUTPUT DELETED.Id WHERE Id = @id");
    if (!r.recordset.length) return res.status(404).json({ error: "Not found" });
    res.json({ message: "Material removed" });
  } catch (err) {
    fail(res, err, "DELETE /materials/:id");
  }
});

// ── Civil Work DPR: read-only progress for a location ────────────────────────────────────────────────────────────────
// GET /summary[?projectId=&blockId=&floorNo=] — each approved BOQ line that has checks (every project the user can see,
// or the one asked for): units, and per check how many units have it approved / waiting / sent back.
router.get("/summary", async (req, res) => {
  const projectId = toId(req.query.projectId);
  if (projectId && !projectAllowed(req.projectScope, projectId)) return res.status(403).json({ error: "You don't have access to this project." });
  const blockId = toId(req.query.blockId);
  const floorNo = req.query.floorNo === undefined || req.query.floorNo === "" ? null : String(req.query.floorNo);
  try {
    const r = await getPool().request().input("p", sql.Int, projectId).input("blk", sql.Int, blockId).input("f", sql.NVarChar(50), floorNo).query(`
      SELECT u.BoqID, ${boqLabel} AS BoqNo, pr.name AS ProjectName, blk.BlockName, b.FloorNo, u.ActivityId,
             (SELECT MAX(ActivityName) FROM dbo.BoqActivities WHERE BoqID = u.BoqID AND TRY_CAST(ActivityId AS INT) = u.ActivityId) AS ActivityName,
             t.Id AS CheckTypeId, t.Name AS CheckName, ac.SortOrder,
             COUNT(DISTINCT u.Id) AS Units,
             SUM(CASE WHEN c.Status = 'Approved' THEN 1 ELSE 0 END) AS Approved,
             SUM(CASE WHEN c.Status = 'Pending' THEN 1 ELSE 0 END) AS Pending,
             SUM(CASE WHEN c.Status = 'Rejected' THEN 1 ELSE 0 END) AS SentBack
      FROM dbo.EngCheckUnit u
      JOIN dbo.BOQ b ON b.BoqID = u.BoqID
      LEFT JOIN dbo.BlockMaster blk ON blk.Id = b.BlockId
      LEFT JOIN dbo.enterprise pr ON pr.id = b.ProjectId
      JOIN dbo.EngActivityCheck ac ON ac.ActivityId = u.ActivityId
      JOIN dbo.EngCheckType t ON t.Id = ac.CheckTypeId
      LEFT JOIN dbo.EngCheck c ON c.UnitId = u.Id AND c.CheckTypeId = t.Id
      WHERE (@p IS NULL OR b.ProjectId = @p) AND b.Status = 'Approved'${projectPredicate(req.projectScope, "b.ProjectId")}
        AND (@blk IS NULL OR b.BlockId = @blk)
        AND (@f IS NULL OR CAST(b.FloorNo AS NVARCHAR(50)) = @f)
      GROUP BY u.BoqID, b.DocNo, b.BoqNo, b.BoqID, pr.name, blk.BlockName, b.FloorNo, u.ActivityId, t.Id, t.Name, ac.SortOrder
      ORDER BY u.BoqID DESC, u.ActivityId, ac.SortOrder`);
    const lines = new Map();
    for (const row of r.recordset) {
      const key = `${row.BoqID}:${row.ActivityId}`;
      if (!lines.has(key)) lines.set(key, { boqId: row.BoqID, boqNo: row.BoqNo, projectName: row.ProjectName, blockName: row.BlockName, floorNo: row.FloorNo, activityId: row.ActivityId, activityName: row.ActivityName, units: row.Units, checks: [] });
      lines.get(key).checks.push({ checkTypeId: row.CheckTypeId, name: row.CheckName, approved: row.Approved, pending: row.Pending, sentBack: row.SentBack });
    }
    res.json([...lines.values()]);
  } catch (err) {
    fail(res, err, "GET /summary");
  }
});

// ── Approval Inbox review ─────────────────────────────────────────────────────────────────────────────────────────────
// Checks are approved in the Approval Inbox, not on the Progress page. Its review panel loads the record from
// `${apiEndpoint}/:id`; approvers hold the inbox right, not necessarily this page's. Declared last so the named routes
// above (/types, /boqs, /summary …) match first.
const INBOX_PAGE = "approval-inbox";

async function readForReview(pool, req, id) {
  const c = await readCheck(pool, id);
  const ctx = await readContext(pool, c.UnitId, c.CheckTypeId);
  if (!projectAllowed(req.projectScope, ctx.unit.ProjectId)) throw httpError(403, "You don't have access to this project.");
  return { c, ctx };
}

router.get("/:checkId", requirePageRight(INBOX_PAGE, "view"), async (req, res) => {
  const id = toId(req.params.checkId);
  if (!id) return res.status(404).json({ error: "Not found" });
  try {
    const pool = getPool();
    const { c, ctx } = await readForReview(pool, req, id);
    const r = await pool.request().input("id", sql.Int, id).input("u", sql.Int, c.UnitId).query(`
      SELECT Id, SlotKey, FileName, MimeType, SizeBytes FROM dbo.EngCheckFile WHERE CheckId = @id ORDER BY Id;
      SELECT u.UnitLabel, u.UnitType, COALESCE(b.DocNo, b.BoqNo) AS BoqNo, b.BoqID, b.FloorNo, pr.name AS ProjectName,
             bm.BlockName, am.activity_name AS ActivityName
      FROM dbo.EngCheckUnit u JOIN dbo.BOQ b ON b.BoqID = u.BoqID
      LEFT JOIN dbo.enterprise pr ON pr.id = b.ProjectId
      LEFT JOIN dbo.BlockMaster bm ON bm.Id = b.BlockId
      LEFT JOIN dbo.EngineeringActivityMaster am ON am.id = u.ActivityId
      WHERE u.Id = @u;
      SELECT x.CheckTypeId, x.Status FROM dbo.EngCheck x WHERE x.UnitId = @u;`);
    const head = r.recordsets[1][0] || {};
    const statusOf = Object.fromEntries(r.recordsets[2].map((x) => [x.CheckTypeId, x.Status]));
    const values = parseObj(c.ValuesJson);
    const files = r.recordsets[0];
    res.json({
      engCheck: {
        id: c.Id,
        status: c.Status,
        checkName: ctx.type.name,
        order: ctx.index + 1,
        of: ctx.template.checks.length,
        checkDate: c.CheckDate,
        remarks: c.Remarks,
        boqId: head.BoqID,
        boqNo: head.BoqNo,
        place: [head.ProjectName, head.BlockName, head.FloorNo ? `Floor ${head.FloorNo}` : null].filter(Boolean).join(" · "),
        activityId: ctx.unit.ActivityId,
        activityName: head.ActivityName,
        // A typed unit's label starts with its type ("Pile 600 mm · Pile 3"): give the type and the unit apart.
        unitLabel: head.UnitType && String(head.UnitLabel || "").startsWith(`${head.UnitType} · `) ? head.UnitLabel.slice(head.UnitType.length + 3) : head.UnitLabel,
        unitType: head.UnitType,
        readings: ctx.type.fields.map((f) => ({ label: f.label, kind: f.kind, unit: f.unit || null, required: !!f.required, value: values[f.key] ?? null })),
        files: ctx.type.files.map((slot) => ({
          label: slot.label,
          required: !!slot.required,
          items: files.filter((f) => f.SlotKey === slot.key).map((f) => ({ id: f.Id, fileName: f.FileName, mimeType: f.MimeType, size: f.SizeBytes })),
        })),
        // The checks before and after this one on the same unit, in order.
        steps: ctx.template.checks.map((t) => ({ name: t.name, status: statusOf[t.checkTypeId] || null, current: t.checkTypeId === c.CheckTypeId })),
      },
    });
  } catch (err) {
    fail(res, err, "GET /:id (review)");
  }
});

// A file of that check, for the review panel.
router.get("/:checkId/files/:fileId", requirePageRight(INBOX_PAGE, "view"), async (req, res) => {
  const id = toId(req.params.checkId);
  const fileId = toId(req.params.fileId);
  if (!id || !fileId) return res.status(400).json({ error: "Invalid id" });
  try {
    const pool = getPool();
    await readForReview(pool, req, id);
    const r = await pool.request().input("id", sql.Int, id).input("f", sql.Int, fileId)
      .query("SELECT FileName, MimeType, FileData FROM dbo.EngCheckFile WHERE Id = @f AND CheckId = @id");
    const f = r.recordset[0];
    if (!f) return res.status(404).json({ error: "File not found" });
    res.setHeader("Content-Type", f.MimeType);
    res.setHeader("Content-Disposition", `inline; filename="${encodeURIComponent(f.FileName)}"`);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "private, max-age=300");
    res.send(f.FileData);
  } catch (err) {
    fail(res, err, "GET /:id/files/:fileId (review)");
  }
});

module.exports = router;
