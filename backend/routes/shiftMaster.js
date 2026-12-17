const allowRoles = require("../middleware/role");
const { pageRightByMethod } = require("../middleware/requirePageRight");
const express = require("express");
const { cache } = require("../middleware/cache");
const { bumpCacheVersion } = require("../redis");
const router = express.Router();
const apiRateLimit = require("../middleware/apiRateLimit");
router.use(apiRateLimit);
const { getPool, sql } = require("../db");

const isUniqueViolation = (err) => /UQ_ShiftMaster_Name|UQ_ShiftMaster_Code/i.test(err.message || "");
const uniqueViolationMessage = (err) =>
  /UQ_ShiftMaster_Code/i.test(err.message || "")
    ? "A shift with this Shift Code already exists"
    : "A shift with this name already exists";

// GET all shifts
// Migration 768: the grace time allowed on the shift.
let graceCol = null;
async function hasGraceCol(pool) {
  if (graceCol == null) graceCol = !!(await pool.request().query("SELECT COL_LENGTH('dbo.ShiftMaster', 'GraceId') AS c")).recordset[0].c;
  return graceCol;
}
async function saveGrace(pool, shiftId, graceId) {
  if (graceId === undefined || !(await hasGraceCol(pool))) return;
  const g = graceId === null || graceId === "" ? null : Number(graceId);
  await pool.request().input("Id", sql.Int, shiftId).input("G", sql.Int, Number.isInteger(g) ? g : null)
    .query("UPDATE dbo.ShiftMaster SET GraceId = @G WHERE ShiftId = @Id");
}

router.get("/", cache("shift-master", 300), async (req, res) => {
  try {
    const pool = getPool();
    const g = await hasGraceCol(pool);
    const result = await pool.request().query(`
      SELECT s.ShiftId, s.ShiftName, s.ShiftCode, s.InTime, s.OutTime, s.WeekOff, s.IsActive, s.CreatedAt, s.UpdatedAt
             ${g ? ", s.GraceId, gt.GraceName, gt.TimeMinutes AS GraceMinutes" : ""}
      FROM dbo.ShiftMaster s ${g ? "LEFT JOIN dbo.GraceTimeMaster gt ON gt.GraceId = s.GraceId" : ""}
      ORDER BY s.ShiftName
    `);
    res.json(result.recordset);
  } catch (err) {
    console.error("[shift-master] GET error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// POST — add shift
router.post("/", pageRightByMethod("shift-master"), async (req, res) => {
  const { ShiftName, ShiftCode, InTime, OutTime, WeekOff, IsActive } = req.body;
  if (!ShiftName?.trim()) return res.status(400).json({ error: "ShiftName is required" });
  if (!ShiftCode?.trim()) return res.status(400).json({ error: "ShiftCode is required" });
  if (!InTime?.trim()) return res.status(400).json({ error: "InTime is required" });
  if (!OutTime?.trim()) return res.status(400).json({ error: "OutTime is required" });
  const createdBy = req.user?.userId || null;
  try {
    const pool = getPool();
    await pool
      .request()
      .input("Name", sql.NVarChar(100), ShiftName.trim())
      .input("Code", sql.NVarChar(30), ShiftCode.trim())
      .input("InTime", sql.NVarChar(10), InTime.trim())
      .input("OutTime", sql.NVarChar(10), OutTime.trim())
      .input("WeekOff", sql.NVarChar(20), WeekOff || null)
      .input("IsActive", sql.Bit, IsActive !== false ? 1 : 0)
      .input("CreatedBy", sql.Int, createdBy)
      .query(`
        INSERT INTO dbo.ShiftMaster (ShiftName, ShiftCode, InTime, OutTime, WeekOff, IsActive, CreatedBy, CreatedAt)
        OUTPUT INSERTED.ShiftId
        VALUES (@Name, @Code, @InTime, @OutTime, @WeekOff, @IsActive, @CreatedBy, SYSUTCDATETIME())
      `).then(async (r) => { await saveGrace(pool, r.recordset[0].ShiftId, req.body.GraceId); return r; });
    await bumpCacheVersion("shift-master");
    res.json({ message: "Shift added successfully" });
  } catch (err) {
    if (isUniqueViolation(err)) {
      return res.status(409).json({ error: uniqueViolationMessage(err) });
    }
    console.error("[shift-master] POST error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// PUT — update shift
router.put("/:id", pageRightByMethod("shift-master"), async (req, res) => {
  const { id } = req.params;
  const { ShiftName, ShiftCode, InTime, OutTime, WeekOff, IsActive } = req.body;
  if (!ShiftName?.trim()) return res.status(400).json({ error: "ShiftName is required" });
  if (!ShiftCode?.trim()) return res.status(400).json({ error: "ShiftCode is required" });
  if (!InTime?.trim()) return res.status(400).json({ error: "InTime is required" });
  if (!OutTime?.trim()) return res.status(400).json({ error: "OutTime is required" });
  const updatedBy = req.user?.userId || null;
  try {
    const pool = getPool();
    await pool
      .request()
      .input("Id", sql.Int, parseInt(id))
      .input("Name", sql.NVarChar(100), ShiftName.trim())
      .input("Code", sql.NVarChar(30), ShiftCode.trim())
      .input("InTime", sql.NVarChar(10), InTime.trim())
      .input("OutTime", sql.NVarChar(10), OutTime.trim())
      .input("WeekOff", sql.NVarChar(20), WeekOff || null)
      .input("IsActive", sql.Bit, IsActive !== false ? 1 : 0)
      .input("UpdatedBy", sql.Int, updatedBy)
      .query(`
        UPDATE dbo.ShiftMaster SET
          ShiftName = @Name, ShiftCode = @Code, InTime = @InTime, OutTime = @OutTime,
          WeekOff = @WeekOff, IsActive = @IsActive, UpdatedBy = @UpdatedBy, UpdatedAt = SYSUTCDATETIME()
        WHERE ShiftId = @Id
      `);
    await saveGrace(pool, parseInt(id), req.body.GraceId);
    await bumpCacheVersion("shift-master");
    res.json({ message: "Shift updated successfully" });
  } catch (err) {
    if (isUniqueViolation(err)) {
      return res.status(409).json({ error: uniqueViolationMessage(err) });
    }
    console.error("[shift-master] PUT error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// DELETE
router.delete("/:id", pageRightByMethod("shift-master"), async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isFinite(id) || id <= 0) return res.status(400).json({ error: "Invalid id" });
  try {
    const pool = getPool();
    const existing = await pool.request().input("Id", sql.Int, id)
      .query("SELECT ShiftName FROM dbo.ShiftMaster WHERE ShiftId = @Id");
    if (!existing.recordset.length) return res.status(404).json({ error: "Shift not found" });
    await pool.request().input("Id", sql.Int, id).query("DELETE FROM dbo.ShiftMaster WHERE ShiftId = @Id");
    await bumpCacheVersion("shift-master");
    res.json({ message: `Shift "${existing.recordset[0].ShiftName}" deleted successfully` });
  } catch (err) {
    console.error("[shift-master] DELETE error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
