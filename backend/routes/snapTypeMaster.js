/**
 * Snap Types (Setup): the kinds of snap (break) an employee can take — dbo.AttendanceBreakType (migrations 673, 766).
 * Each says whether its time counts as working time, how many minutes are allowed and whether a note is needed.
 * A snap copies these rules when it starts, so changing a type never rewrites past days.
 */
const express = require("express");
const router = express.Router();
const apiRateLimit = require("../middleware/apiRateLimit");
const { pageRightByMethod } = require("../middleware/requirePageRight");
const { getPool, sql } = require("../db");
router.use(apiRateLimit);
router.use(pageRightByMethod("snap-type-master"));

const bad = (res, m, s = 400) => res.status(s).json({ error: m });
function clean(b) {
  const name = String(b.SnapType ?? "").trim().replace(/\s+/g, " ");
  const m = b.AllowedMinutes;
  const minutes = m === null || m === "" || m === undefined ? null : Number(m);
  if (minutes !== null && !(Number.isInteger(minutes) && minutes >= 0 && minutes <= 1440)) return { error: "Allowed minutes must be a whole number from 0 to 1440, or empty for no limit." };
  return { name, minutes, countsAsWork: !!b.CountsAsWork, requiresNote: !!b.RequiresNote, active: b.IsActive !== false, sort: Number.isInteger(Number(b.SortOrder)) ? Number(b.SortOrder) : null };
}

router.get("/", async (req, res) => {
  try {
    const r = await getPool().request().query(`
      SELECT t.BreakType AS SnapType, CAST(CASE WHEN t.DeductFromWork = 1 THEN 0 ELSE 1 END AS BIT) AS CountsAsWork, t.AllowedMinutes, t.RequiresNote, t.IsActive, t.SortOrder,
             (SELECT COUNT(*) FROM dbo.EmployeeAttendanceBreak b WHERE b.BreakType = t.BreakType) AS TimesUsed
      FROM dbo.AttendanceBreakType t ORDER BY t.SortOrder, t.BreakType`);
    res.json(r.recordset);
  } catch (e) { console.error("[snap-type] list:", e.message); res.status(500).json({ error: e.message }); }
});

router.post("/", async (req, res) => {
  const c = clean(req.body || {});
  if (c.error) return bad(res, c.error);
  if (!c.name || c.name.length > 40) return bad(res, "Snap name is required (up to 40 characters).");
  try {
    const r = await getPool().request().input("T", sql.NVarChar(40), c.name).input("D", sql.Bit, c.countsAsWork ? 0 : 1).input("M", sql.Int, c.minutes)
      .input("N", sql.Bit, c.requiresNote ? 1 : 0).input("A", sql.Bit, c.active ? 1 : 0).input("S", sql.Int, c.sort).input("By", sql.Int, req.user?.userId ?? null).query(`
        IF EXISTS (SELECT 1 FROM dbo.AttendanceBreakType WHERE BreakType = @T) SELECT 0 AS ok
        ELSE BEGIN
          INSERT INTO dbo.AttendanceBreakType (BreakType, DeductFromWork, AllowedMinutes, RequiresNote, IsActive, SortOrder, UpdatedBy, UpdatedAt)
          VALUES (@T, @D, @M, @N, @A, ISNULL(@S, (SELECT ISNULL(MAX(SortOrder), 0) + 1 FROM dbo.AttendanceBreakType)), @By, SYSUTCDATETIME());
          SELECT 1 AS ok
        END`);
    if (!r.recordset[0].ok) return bad(res, `A snap type named "${c.name}" already exists.`, 409);
    res.json({ message: "Snap type added" });
  } catch (e) { console.error("[snap-type] add:", e.message); res.status(500).json({ error: e.message }); }
});

router.put("/:type", async (req, res) => {
  const c = clean(req.body || {});
  if (c.error) return bad(res, c.error);
  try {
    const r = await getPool().request().input("T", sql.NVarChar(40), String(req.params.type)).input("D", sql.Bit, c.countsAsWork ? 0 : 1).input("M", sql.Int, c.minutes)
      .input("N", sql.Bit, c.requiresNote ? 1 : 0).input("A", sql.Bit, c.active ? 1 : 0).input("S", sql.Int, c.sort).input("By", sql.Int, req.user?.userId ?? null).query(`
        UPDATE dbo.AttendanceBreakType SET DeductFromWork = @D, AllowedMinutes = @M, RequiresNote = @N, IsActive = @A, SortOrder = ISNULL(@S, SortOrder),
          UpdatedBy = @By, UpdatedAt = SYSUTCDATETIME() WHERE BreakType = @T`);
    if (!r.rowsAffected[0]) return bad(res, "Snap type not found.", 404);
    res.json({ message: "Snap type saved" });
  } catch (e) { console.error("[snap-type] save:", e.message); res.status(500).json({ error: e.message }); }
});

router.delete("/:type", async (req, res) => {
  try {
    const pool = getPool();
    const t = String(req.params.type);
    const used = (await pool.request().input("T", sql.NVarChar(40), t).query("SELECT COUNT(*) AS n FROM dbo.EmployeeAttendanceBreak WHERE BreakType = @T")).recordset[0].n;
    if (used) return bad(res, `"${t}" is used on ${used} past snap(s), so it can't be deleted. Set it Inactive instead — employees won't see it any more.`, 409);
    const active = (await pool.request().input("T", sql.NVarChar(40), t).query("SELECT COUNT(*) AS n FROM dbo.AttendanceBreakType WHERE IsActive = 1 AND BreakType <> @T")).recordset[0].n;
    if (!active) return bad(res, "Keep at least one active snap type.", 409);
    const r = await pool.request().input("T", sql.NVarChar(40), t).query("DELETE FROM dbo.AttendanceBreakType WHERE BreakType = @T");
    if (!r.rowsAffected[0]) return bad(res, "Snap type not found.", 404);
    res.json({ message: "Snap type deleted" });
  } catch (e) { console.error("[snap-type] delete:", e.message); res.status(500).json({ error: e.message }); }
});

module.exports = router;
