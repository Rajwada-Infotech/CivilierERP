const allowRoles = require("../middleware/role");
const { pageRightByMethod, requirePageRight } = require("../middleware/requirePageRight");
const express = require("express");
const { cache } = require("../middleware/cache");
const { bumpCacheVersion } = require("../redis");
const router = express.Router();
const apiRateLimit = require("../middleware/apiRateLimit");
router.use(apiRateLimit);
const { getPool, sql } = require("../db");
const leaveLedger = require("../services/leaveLedger");

const LEAVE_TYPES = ["Casual", "Sick", "Earned", "Unpaid", "Comp Off"];
const STATUSES = ["Pending", "Approved", "Rejected"];

const SELECT_COLUMNS = `
  SELECT l.LeaveId, l.EmployeeId, e.EmployeeCode, e.EmployeeName, l.LeaveType,
         l.FromDate, l.ToDate, l.TotalDays, l.Reason, l.Status, l.HrRemarks, l.IsActive, l.CreatedAt, l.UpdatedAt
  FROM dbo.LeaveRecord l
  JOIN dbo.EmployeeMaster e ON e.EmployeeId = l.EmployeeId
`;

const ymd = (d) => new Date(d).toISOString().slice(0, 10);
const halfCol = async (pool) => ((await leaveLedger.hasRules(pool)) ? ", l.IsHalfDay" : ", CAST(0 AS BIT) AS IsHalfDay");

/** Adds how each application is charged under the leave rules: paid / unpaid / sandwich / over-the-monthly-limit days. */
async function withLedger(pool, rows) {
  const pairs = new Map();
  for (const r of rows) {
    if (r.Status === "Rejected" || !r.IsActive) continue;
    for (let y = new Date(r.FromDate).getUTCFullYear(); y <= new Date(r.ToDate).getUTCFullYear(); y++) pairs.set(`${r.EmployeeId}:${y}`, [r.EmployeeId, y]);
  }
  const books = await leaveLedger.ledgers(pool, [...pairs.values()]);
  const limit = (await leaveLedger.settings(pool)).monthlyLimitDays;
  return rows.map((r) => {
    const agg = { units: 0, paid: 0, unpaid: 0, sandwich: 0, overLimit: 0, overLimitDates: [], sandwichDates: [] };
    for (const [k, book] of books) {
      if (!k.startsWith(`${r.EmployeeId}:`) || !book) continue;
      const b = book.byLeave[r.LeaveId];
      if (!b) continue;
      for (const f of ["units", "paid", "unpaid", "sandwich", "overLimit"]) agg[f] += b[f];
      agg.overLimitDates.push(...b.overLimitDates); agg.sandwichDates.push(...b.sandwichDates);
    }
    return { ...r, ChargedDays: agg.units, PaidDays: agg.paid, UnpaidDays: agg.unpaid, SandwichDays: agg.sandwich,
      SandwichDates: agg.sandwichDates, OverLimitDays: agg.overLimit, OverLimitDates: agg.overLimitDates, MonthlyLimit: limit };
  });
}

/** Validated body → { from, to, half, days } (days = working days, half day = 0.5). */
async function dates(pool, body) {
  const half = body.IsHalfDay === true;
  if (half && !(await leaveLedger.hasRules(pool))) throw Object.assign(new Error("Half-day leave needs migration 747."), { status: 400 });
  const from = ymd(body.FromDate), to = half ? from : ymd(body.ToDate);
  const days = await leaveLedger.workingDays(pool, Number(body.EmployeeId), from, to, half);
  return { from, to, half, days };
}

// Leave settings: monthly warning limit and service months before leave starts (HR).
router.get("/settings", requirePageRight("attendance-leave-overtime", "view"), async (req, res) => {
  try { res.json(await leaveLedger.settings(getPool())); } catch (err) { res.status(500).json({ error: err.message }); }
});
router.put("/settings", pageRightByMethod("attendance-leave-overtime"), async (req, res) => {
  try {
    const out = await leaveLedger.saveSettings(getPool(), req.body || {}, req.user?.userId);
    await bumpCacheVersion("leave-record");
    res.json(out);
  } catch (err) { res.status(err.status || 500).json({ error: err.message }); }
});

router.get("/", requirePageRight("attendance-leave-overtime", "view"), cache("leave-record", 300), async (req, res) => {
  try {
    const pool = getPool();
    const cols = SELECT_COLUMNS.replace("l.IsActive,", "l.IsActive" + (await halfCol(pool)) + ",");
    const p = require("../lib/paging").pageOf(req.query);
    if (!p) {
      const result = await pool.request().query(`${cols} ORDER BY l.FromDate DESC, e.EmployeeName`);
      return res.json(await withLedger(pool, result.recordset));
    }
    // One page, searched / filtered / sorted in SQL; the leave rules are worked out for that page only.
    const status = ["active", "inactive", "all"].includes(String(req.query.status)) ? String(req.query.status) : "all";
    const where = `WHERE (@Q IS NULL OR LOWER(e.EmployeeName) LIKE @Q OR LOWER(e.EmployeeCode) LIKE @Q OR LOWER(l.LeaveType) LIKE @Q
                     OR LOWER(l.Status) LIKE @Q OR LOWER(ISNULL(l.Reason, N'')) LIKE @Q)`;
    const act = status === "active" ? " AND l.IsActive = 1" : status === "inactive" ? " AND l.IsActive = 0" : "";
    const { sqlPage } = require("../lib/paging");
    const pg = sqlPage(p, { employeeName: "e.EmployeeName", leaveType: "l.LeaveType", fromDate: "l.FromDate", toDate: "l.ToDate", status: "l.Status" }, "l.FromDate DESC, e.EmployeeName");
    const q = () => pool.request().input("Q", sql.NVarChar(110), p.q ? `%${p.q}%` : null).input("O", sql.Int, pg.offset).input("F", sql.Int, pg.fetch);
    const rows = (await q().query(`${cols} ${where}${act} ORDER BY ${pg.order}, l.LeaveId DESC OFFSET @O ROWS FETCH NEXT @F ROWS ONLY`)).recordset;
    const c = (await q().query(`SELECT COUNT(*) AS allN, SUM(CASE WHEN l.IsActive = 1 THEN 1 ELSE 0 END) AS act
      FROM dbo.LeaveRecord l JOIN dbo.EmployeeMaster e ON e.EmployeeId = l.EmployeeId ${where}`)).recordset[0];
    const counts = { all: c.allN || 0, active: c.act || 0, inactive: (c.allN || 0) - (c.act || 0) };
    res.json({ rows: await withLedger(pool, rows), total: status === "active" ? counts.active : status === "inactive" ? counts.inactive : counts.all, page: p.page, pageSize: p.pageSize, counts });
  } catch (err) {
    console.error("[leave-record] GET error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

router.post("/", pageRightByMethod("attendance-leave-overtime"), async (req, res) => {
  const { EmployeeId, LeaveType, FromDate, ToDate, Reason, Status, IsActive } = req.body;
  if (!EmployeeId) return res.status(400).json({ error: "Employee is required" });
  if (!LEAVE_TYPES.includes(LeaveType)) return res.status(400).json({ error: `Leave Type must be one of: ${LEAVE_TYPES.join(", ")}` });
  if (!FromDate || !ToDate) return res.status(400).json({ error: "From Date and To Date are required" });
  if (new Date(ToDate) < new Date(FromDate)) return res.status(400).json({ error: "To Date cannot be before From Date" });
  const status = STATUSES.includes(Status) ? Status : "Pending";
  const createdBy = req.user?.userId || null;
  try {
    const pool = getPool();
    const d = await dates(pool, req.body);
    const rules = await leaveLedger.hasRules(pool);
    await pool
      .request()
      .input("EmployeeId", sql.Int, Number(EmployeeId))
      .input("LeaveType", sql.NVarChar(20), LeaveType)
      .input("FromDate", sql.Date, d.from)
      .input("ToDate", sql.Date, d.to)
      .input("TotalDays", sql.Decimal(6, 1), d.days)
      .input("Half", sql.Bit, d.half ? 1 : 0)
      .input("Reason", sql.NVarChar(500), Reason || null)
      .input("Status", sql.NVarChar(20), status)
      .input("IsActive", sql.Bit, IsActive !== false ? 1 : 0)
      .input("CreatedBy", sql.Int, createdBy)
      .query(`
        INSERT INTO dbo.LeaveRecord (EmployeeId, LeaveType, FromDate, ToDate, TotalDays, Reason, Status, IsActive, CreatedBy, CreatedAt${rules ? ", IsHalfDay" : ""})
        VALUES (@EmployeeId, @LeaveType, @FromDate, @ToDate, @TotalDays, @Reason, @Status, @IsActive, @CreatedBy, SYSUTCDATETIME()${rules ? ", @Half" : ""})
      `);
    await bumpCacheVersion("leave-record");
    res.json({ message: "Leave recorded successfully" });
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    console.error("[leave-record] POST error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

router.put("/:id", pageRightByMethod("attendance-leave-overtime"), async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isFinite(id) || id <= 0) return res.status(400).json({ error: "Invalid id" });
  const { EmployeeId, LeaveType, FromDate, ToDate, Reason, Status, IsActive, HrRemarks } = req.body;
  if (!EmployeeId) return res.status(400).json({ error: "Employee is required" });
  if (!LEAVE_TYPES.includes(LeaveType)) return res.status(400).json({ error: `Leave Type must be one of: ${LEAVE_TYPES.join(", ")}` });
  if (!FromDate || !ToDate) return res.status(400).json({ error: "From Date and To Date are required" });
  if (new Date(ToDate) < new Date(FromDate)) return res.status(400).json({ error: "To Date cannot be before From Date" });
  const status = STATUSES.includes(Status) ? Status : "Pending";
  const updatedBy = req.user?.userId || null;
  try {
    const pool = getPool();
    const d = await dates(pool, req.body);
    const rules = await leaveLedger.hasRules(pool);
    const before = (await pool.request().input("Id", sql.Int, id).query("SELECT Status FROM dbo.LeaveRecord WHERE LeaveId = @Id")).recordset[0];
    await pool
      .request()
      .input("Id", sql.Int, id)
      .input("EmployeeId", sql.Int, Number(EmployeeId))
      .input("LeaveType", sql.NVarChar(20), LeaveType)
      .input("FromDate", sql.Date, d.from)
      .input("ToDate", sql.Date, d.to)
      .input("TotalDays", sql.Decimal(6, 1), d.days)
      .input("Half", sql.Bit, d.half ? 1 : 0)
      .input("Reason", sql.NVarChar(500), Reason || null)
      .input("Status", sql.NVarChar(20), status)
      .input("IsActive", sql.Bit, IsActive !== false ? 1 : 0)
      .input("HrRemarks", sql.NVarChar(500), HrRemarks === undefined ? null : String(HrRemarks).trim().slice(0, 500) || null)
      .input("HrRemarksSet", sql.Bit, HrRemarks === undefined ? 0 : 1)
      .input("UpdatedBy", sql.Int, updatedBy)
      .query(`
        UPDATE dbo.LeaveRecord SET
          EmployeeId = @EmployeeId, LeaveType = @LeaveType, FromDate = @FromDate, ToDate = @ToDate,
          TotalDays = @TotalDays, Reason = @Reason, Status = @Status${rules ? ", IsHalfDay = @Half" : ""},
          HrRemarks = CASE WHEN @HrRemarksSet = 1 THEN @HrRemarks ELSE HrRemarks END,
          IsActive = @IsActive, UpdatedBy = @UpdatedBy, UpdatedAt = SYSUTCDATETIME()
        WHERE LeaveId = @Id
      `);
    await bumpCacheVersion("leave-record");
    // The employee hears about HR's decision on their phone.
    if (before && before.Status !== status && (status === "Approved" || status === "Rejected")) {
      const fmt = (x) => new Date(x).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });
      require("../services/employeeNotify").notifyEmployee(pool, Number(EmployeeId), "leave_decision", `Leave ${status.toLowerCase()}`,
        `${LeaveType} leave ${fmt(d.from)}${d.to && String(d.to) !== String(d.from) ? ` – ${fmt(d.to)}` : ""} was ${status.toLowerCase()}${HrRemarks ? `: ${String(HrRemarks).slice(0, 120)}` : "."}`, id, "leave").catch(() => {});
    }
    res.json({ message: "Leave updated successfully" });
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    console.error("[leave-record] PUT error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

router.delete("/:id", pageRightByMethod("attendance-leave-overtime"), async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isFinite(id) || id <= 0) return res.status(400).json({ error: "Invalid id" });
  try {
    const pool = getPool();
    const existing = await pool.request().input("Id", sql.Int, id)
      .query("SELECT LeaveId FROM dbo.LeaveRecord WHERE LeaveId = @Id");
    if (!existing.recordset.length) return res.status(404).json({ error: "Leave record not found" });
    await pool.request().input("Id", sql.Int, id).query("DELETE FROM dbo.LeaveRecord WHERE LeaveId = @Id");
    await bumpCacheVersion("leave-record");
    res.json({ message: "Leave record deleted" });
  } catch (err) {
    console.error("[leave-record] DELETE error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
