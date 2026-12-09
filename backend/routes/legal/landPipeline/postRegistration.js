"use strict";

const { pageable } = require("../paging");
const { getPool, sql } = require("../../../db");
const { requirePageRight } = require("../../../middleware/requirePageRight");
const { writeAudit } = require("../legalAudit");
const express = require("express");
const projectGuard = require("../projectGuard");
const { LAND_PAGE, idParam, text, CLEARANCE_KINDS, clearanceReady, CLEARANCE_SELECT } = require("./shared");

// Post-registration compliance.
const router = express.Router();
router.param("id", projectGuard.landParam("auto"));

// ── Post-registration compliance (after Deed Registration → Submit) ───────────────────────────────────────────────
const POST_REG_TASKS = ["Registered deed verification", "Mutation application", "Updated Khatian / RoR", "Updated land records",
  "Land tax / revenue update", "Ownership record update", "Project mapping eligibility"];
const POST_REG_STATUS = ["Not Started", "Application Submitted", "Under Processing", "Additional Documents Required", "Completed", "Rejected"];
const postRegReady = async (pool) => !!(await pool.request().query("SELECT OBJECT_ID('dbo.LegalPostRegTask', 'U') AS t")).recordset[0].t;

/**
 * The company's own acquisition, written into the land's ownership chain when the registered deed is submitted (New
 * Acquisition land only): a Sale transfer from the current owners to the company (deed no., office, date, value from
 * Deed Registration), the current owners' records closed on that date, and the company recorded as owner (100%).
 * Nothing is typed again; Post-Registration's "Ownership record update" task is where it is checked.
 */
async function recordCompanyTransfer(pool, req, landId, fileId) {
  const l = (await pool.request().input("Id", sql.Int, landId).query(`
    SELECT l.EntryType, l.Area, l.AreaUnitId, l.ConsTotalAmount, l.RegDeedNo, l.RegOfficeId,
           CONVERT(char(10), ISNULL(l.RegFinalDate, CAST(GETDATE() AS DATE)), 23) AS RegDate,
           COALESCE((SELECT c.name FROM dbo.enterprise c WHERE c.id = p.company_id), (SELECT c.name FROM dbo.enterprise c WHERE c.id = p.belongs_to), N'Company') AS Company,
           (SELECT STRING_AGG(o.OwnerName, N', ') FROM dbo.LegalOwnershipRecord o WHERE o.LandId = l.LandId AND o.IsActive = 1 AND o.ValidTo IS NULL) AS Sellers
    FROM dbo.LegalLand l LEFT JOIN dbo.enterprise p ON p.id = l.ProjectId WHERE l.LandId = @Id`)).recordset[0];
  if (!l || l.EntryType !== "New Acquisition") return;
  const has = (await pool.request().input("Id", sql.Int, landId).input("N", sql.NVarChar(200), l.Company)
    .query("SELECT 1 AS x FROM dbo.LegalOwnershipRecord WHERE LandId = @Id AND OwnerName = @N AND IsActive = 1 AND ValidTo IS NULL")).recordset[0];
  if (has) return;
  const userId = req.user?.userId || null;
  const ev = (await pool.request().input("Id", sql.Int, landId).input("D", sql.Date, l.RegDate).input("From", sql.NVarChar(200), (l.Sellers || "").slice(0, 200) || null)
    .input("To", sql.NVarChar(200), l.Company).input("Deed", sql.NVarChar(60), l.RegDeedNo).input("Off", sql.Int, l.RegOfficeId)
    .input("Area", sql.Decimal(18, 6), l.Area).input("Unit", sql.Int, l.AreaUnitId).input("Val", sql.Decimal(18, 2), l.ConsTotalAmount).input("F", sql.Int, fileId).input("U", sql.Int, userId)
    .query(`INSERT INTO dbo.LegalOwnershipEvent (LandId, TransferTypeId, EventDate, PreviousOwnerName, NewOwnerName, DeedNo, RegistrationOfficeId, RegistrationDate,
        TransferArea, AreaUnitId, TransferSharePct, TransferValue, DocFileId, Remarks, IsActive, CreatedBy)
      OUTPUT INSERTED.EventId
      VALUES (@Id, (SELECT TOP 1 LookupId FROM dbo.LegalLookupValue WHERE Category = N'transfer-type' AND Name = N'Sale'), @D, @From, @To, @Deed, @Off, @D,
        @Area, @Unit, 100, @Val, @F, N'Company purchase — added at deed registration', 1, @U)`)).recordset[0];
  await pool.request().input("Id", sql.Int, landId).input("D", sql.Date, l.RegDate).input("N", sql.NVarChar(200), l.Company).input("E", sql.Int, ev.EventId).input("U", sql.Int, userId)
    .query(`UPDATE dbo.LegalOwnershipRecord SET ValidTo = @D, UpdatedBy = @U, UpdatedAt = SYSUTCDATETIME() WHERE LandId = @Id AND IsActive = 1 AND ValidTo IS NULL;
      INSERT INTO dbo.LegalOwnershipRecord (LandId, OwnerName, OwnershipTypeId, SharePct, ValidFrom, EventId, IsActive, CreatedBy)
      VALUES (@Id, @N, (SELECT TOP 1 LookupId FROM dbo.LegalLookupValue WHERE Category = N'ownership-type' AND Name = N'Company'), 100, @D, @E, 1, @U);`);
  await writeAudit(pool, req, { action: "Company acquisition recorded in ownership chain", entityType: "Land Property", entityId: landId, landId, newValue: { company: l.Company, from: l.Sellers, date: l.RegDate } });
}

async function createPostRegTasks(pool, req, landId) {
  if (!(await postRegReady(pool))) return;
  for (const [i, t] of POST_REG_TASKS.entries()) {
    await pool.request().input("Id", sql.Int, landId).input("No", sql.Int, i + 1).input("T", sql.NVarChar(100), t).query(
      "IF NOT EXISTS (SELECT 1 FROM dbo.LegalPostRegTask WHERE LandId = @Id AND Task = @T) INSERT INTO dbo.LegalPostRegTask (LandId, TaskNo, Task) VALUES (@Id, @No, @T)");
  }
  await writeAudit(pool, req, { action: "Post-registration tasks created", entityType: "Land Property", entityId: landId, landId });
}

// GET /post-registration/list — registered lands with their compliance tasks.
router.get("/post-registration/list", requirePageRight(LAND_PAGE, "view"), pageable("lands"), async (_req, res) => {
  try {
    const pool = getPool();
    if (!(await postRegReady(pool))) return res.json({ lands: [], statuses: POST_REG_STATUS });
    // Lands registered before this feature get their tasks the first time the list is opened.
    const missing = (await pool.request().query(
      "SELECT l.LandId FROM dbo.LegalLand l WHERE l.IsActive = 1 AND l.WorkflowStatus = N'Registered' AND NOT EXISTS (SELECT 1 FROM dbo.LegalPostRegTask t WHERE t.LandId = l.LandId)")).recordset;
    for (const m of missing) await createPostRegTasks(pool, { user: { userId: null }, ip: "" }, m.LandId);
    const lands = (await pool.request().query(`
      SELECT l.LandId, l.LandCode, l.LandName, l.ProjectId, d.DistrictName, m.MouzaName, l.RegCompletedAt, l.RegDeedFileId,
             (SELECT FileName FROM dbo.LegalMasterFile f WHERE f.FileId = l.RegDeedFileId) AS RegDeedFileName
      FROM dbo.LegalLand l LEFT JOIN dbo.LegalDistrict d ON d.DistrictId = l.DistrictId LEFT JOIN dbo.LegalMouza m ON m.MouzaId = l.MouzaId
      WHERE l.IsActive = 1 AND l.WorkflowStatus = N'Registered' ORDER BY l.RegCompletedAt DESC`)).recordset;
    const taskCols = !!(await pool.request().query("SELECT COL_LENGTH('dbo.LegalPostRegTask', 'AssignedUserId') AS c")).recordset[0].c;
    const tasks = (await pool.request().query(`
      SELECT t.TaskId, t.LandId, t.TaskNo, t.Task, t.Status, t.RefNo, CONVERT(char(10), t.DueDate, 23) AS DueDate, t.Remarks, t.FileId,
             ${taskCols ? "t.AssignedUserId, (SELECT name FROM dbo.users WHERE id = t.AssignedUserId) AS AssignedName, t.CompletedAt, (SELECT name FROM dbo.users WHERE id = t.CompletedBy) AS CompletedByName," : ""}
             (SELECT FileName FROM dbo.LegalMasterFile f WHERE f.FileId = t.FileId) AS FileName, t.UpdatedAt, (SELECT name FROM dbo.users WHERE id = t.UpdatedBy) AS UpdatedByName
      FROM dbo.LegalPostRegTask t JOIN dbo.LegalLand l ON l.LandId = t.LandId AND l.WorkflowStatus = N'Registered' ORDER BY t.LandId, t.TaskNo`)).recordset;
    const clearances = (await clearanceReady(pool)) ? (await pool.request().query(`${CLEARANCE_SELECT} WHERE c.Kind IN (N'LA', N'ULC')`)).recordset : [];
    // V2.1: mutation and conversion, each tracked on its own (LegalMutation.Kind).
    const hasKind = !!(await pool.request().query("SELECT COL_LENGTH('dbo.LegalMutation', 'Kind') AS c")).recordset[0].c;
    const apps = hasKind ? (await pool.request().query(`
      SELECT m.MutationId, m.LandId, m.Kind, m.ApplicationNo, CONVERT(char(10), m.ApplicationDate, 23) AS ApplicationDate, m.OfficeName, m.ApplicationStatus,
             m.AssignedUserId, u.name AS AssignedName, CONVERT(char(10), m.DueDate, 23) AS DueDate, CONVERT(char(10), m.HearingDate, 23) AS HearingDate,
             CONVERT(char(10), m.CompletionDate, 23) AS CompletionDate, m.RequestedClass,
             (SELECT COUNT(*) FROM dbo.LegalApplicationQuery q WHERE q.MutationId = m.MutationId AND q.IsActive = 1 AND q.ResponseDate IS NULL) AS OpenQueries
      FROM dbo.LegalMutation m JOIN dbo.LegalLand l ON l.LandId = m.LandId AND l.WorkflowStatus = N'Registered'
      LEFT JOIN dbo.users u ON u.id = m.AssignedUserId WHERE m.IsActive = 1 ORDER BY m.Kind DESC, m.MutationId`)).recordset : [];
    res.json({ lands: lands.map((l) => ({ ...l, tasks: tasks.filter((t) => t.LandId === l.LandId), applications: apps.filter((a) => a.LandId === l.LandId),
      clearances: Object.keys(CLEARANCE_KINDS).map((k) => ({ Kind: k, Label: CLEARANCE_KINDS[k], Status: "Not Applied", LandId: l.LandId, ...clearances.find((c) => c.LandId === l.LandId && c.Kind === k) })) })),
      statuses: POST_REG_STATUS });
  } catch (err) {
    console.error("[legal-land] post-reg list:", err.message);
    res.status(500).json({ error: "Couldn't load post-registration tasks" });
  }
});

// POST /post-registration/:landId/task { task, dueDate, assignedUserId } — another task (e.g. "Land tax 2027-28", a new
// survey, the next mutation step): post-registration work repeats.
router.post("/post-registration/:landId/task", requirePageRight(LAND_PAGE, "edit"), async (req, res) => {
  const landId = idParam(req.params.landId);
  const task = text(req.body?.task, 200);
  if (!landId || !task) return res.status(400).json({ error: "Write the task" });
  try {
    const pool = getPool();
    const l = (await pool.request().input("L", sql.Int, landId).query("SELECT WorkflowStatus FROM dbo.LegalLand WHERE LandId = @L AND IsActive = 1")).recordset[0];
    if (l?.WorkflowStatus !== "Registered") return res.status(409).json({ error: "Post-registration tasks are for registered land" });
    const due = /^\d{4}-\d{2}-\d{2}$/.test(String(req.body?.dueDate || "")) ? req.body.dueDate : null;
    const cols = !!(await pool.request().query("SELECT COL_LENGTH('dbo.LegalPostRegTask', 'AssignedUserId') AS c")).recordset[0].c;
    await pool.request().input("L", sql.Int, landId).input("T", sql.NVarChar(200), task).input("D", sql.Date, due).input("A", sql.Int, idParam(req.body?.assignedUserId)).input("U", sql.Int, req.user?.userId || null)
      .query(`INSERT INTO dbo.LegalPostRegTask (LandId, TaskNo, Task, Status, DueDate${cols ? ", AssignedUserId" : ""}, UpdatedBy, UpdatedAt)
              SELECT @L, ISNULL(MAX(TaskNo), 0) + 1, @T, N'Not Started', @D${cols ? ", @A" : ""}, @U, SYSUTCDATETIME() FROM dbo.LegalPostRegTask WHERE LandId = @L`);
    await writeAudit(pool, req, { action: "Post-registration task added", entityType: "Land Property", entityId: landId, landId, newValue: { task, due } });
    res.status(201).json({ message: `Task added: ${task}` });
  } catch (err) {
    console.error("[legal-land] post-reg add:", err.message);
    res.status(500).json({ error: "Couldn't add the task" });
  }
});

// PUT /post-registration/task/:taskId { status, refNo, dueDate, remarks, fileId, assignedUserId }
router.put("/post-registration/task/:taskId", requirePageRight(LAND_PAGE, "edit"), async (req, res) => {
  const tid = idParam(req.params.taskId);
  const b = req.body || {};
  if (!tid || !POST_REG_STATUS.includes(b.status)) return res.status(400).json({ error: "Choose the status" });
  if (["Additional Documents Required", "Rejected"].includes(b.status) && !text(b.remarks, 1000)) return res.status(400).json({ error: "Write the remarks" });
  try {
    const pool = getPool();
    const r = await pool.request().input("T", sql.Int, tid).input("S", sql.NVarChar(40), b.status).input("Ref", sql.NVarChar(100), text(b.refNo, 100))
      .input("Due", sql.Date, /^\d{4}-\d{2}-\d{2}$/.test(String(b.dueDate || "")) ? b.dueDate : null).input("R", sql.NVarChar(1000), text(b.remarks, 1000))
      .input("F", sql.Int, b.fileId ? idParam(b.fileId) : null).input("U", sql.Int, req.user?.userId || null).input("A", sql.Int, idParam(b.assignedUserId)).query(`
        UPDATE dbo.LegalPostRegTask SET Status = @S, RefNo = @Ref, DueDate = @Due, Remarks = @R, FileId = ISNULL(@F, FileId), UpdatedBy = @U, UpdatedAt = SYSUTCDATETIME()
        OUTPUT DELETED.Status AS prev, INSERTED.LandId, INSERTED.Task WHERE TaskId = @T;
        -- Assigned user, and who completed it and when (migration 712).
        IF COL_LENGTH('dbo.LegalPostRegTask', 'AssignedUserId') IS NOT NULL
          EXEC sp_executesql N'UPDATE dbo.LegalPostRegTask SET AssignedUserId = ISNULL(@A, AssignedUserId),
                 CompletedBy = CASE WHEN @S = N''Completed'' THEN ISNULL(CompletedBy, @U) END, CompletedAt = CASE WHEN @S = N''Completed'' THEN ISNULL(CompletedAt, SYSUTCDATETIME()) END,
                 AlertOn = NULL WHERE TaskId = @T', N'@A INT, @S NVARCHAR(40), @U INT, @T INT', @A = @A, @S = @S, @U = @U, @T = @T;`);
    if (!r.recordset.length) return res.status(404).json({ error: "Task not found" });
    const t = r.recordset[0];
    await writeAudit(pool, req, { action: "Post-registration task updated", entityType: "Land Property", entityId: t.LandId, landId: t.LandId,
      oldValue: { task: t.Task, status: t.prev }, newValue: { task: t.Task, status: b.status }, remarks: text(b.remarks, 1000), documentRef: b.fileId ? `File ${b.fileId}` : null });
    res.json({ message: `${t.Task}: ${b.status}` });
  } catch (err) {
    console.error("[legal-land] post-reg task:", err.message);
    res.status(500).json({ error: "Couldn't save" });
  }
});


module.exports = router;
module.exports.recordCompanyTransfer = recordCompanyTransfer;
module.exports.createPostRegTasks = createPostRegTasks;
