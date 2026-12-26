const express = require("express");
const router = express.Router();
const multer = require("multer");
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });
const apiRateLimit = require("../middleware/apiRateLimit");
router.use(apiRateLimit);
const { getPool, sql } = require("../db");
const { cache } = require("../middleware/cache");
const { bumpCacheVersion } = require("../redis");
const { hasAnyPageAction, requirePageRight, requireAnyPageRight } = require("../middleware/requirePageRight");
const faceSvc = require("../services/face/faceService");
const { pickStructureVersion, calculateStructure, ctcMismatch } = require("../lib/formulaEngine");
const salaryStructureRoutes = require("./salaryStructure");
const deductions = require("../services/payrollDeductions");
const employment = require("../services/payrollEmployment");
const extras = require("../services/payrollExtras");
const loans = require("../services/employeeLoans");
const { nextEmployeeCode } = require("../services/employeeCode");
const { createEmployeeAccountHead, syncEmployeeAccountHead, deleteAccountHeadById } = require("../services/employeeAccountHead");

const headFields = (body) => ({
  name: body.EmployeeName, phone: body.Mobile, email: body.Email, address: body.Address, isActive: body.IsActive !== false,
});

const SELECT_COLUMNS_TPL = "e.EmployeeId, e.EmployeeCode, e.EmployeeName, e.PhotoBase64, e.DateOfBirth, e.Gender, e.Mobile, e.Email, e.Address, e.EmergencyContactName, e.EmergencyContactPhone, e.JoiningDate, e.ConfirmationDate, e.CompanyId, comp.name AS CompanyName, e.Department, e.Designation, e.BranchLocation, (SELECT STRING_AGG(CAST(x.LocationId AS varchar(10)), ',') FROM dbo.EmployeeWorkLocation x WHERE x.EmployeeId = e.EmployeeId AND {PUNCH}) AS WorkLocationIds, (SELECT STRING_AGG(w.LocationName, ', ') WITHIN GROUP (ORDER BY w.LocationName) FROM dbo.EmployeeWorkLocation x JOIN dbo.WorkLocationMaster w ON w.LocationId = x.LocationId WHERE x.EmployeeId = e.EmployeeId AND {PUNCH}) AS WorkLocationNames, (SELECT STRING_AGG(CAST(x.LocationId AS varchar(10)), ',') FROM dbo.EmployeeWorkLocation x WHERE x.EmployeeId = e.EmployeeId AND {VISIT}) AS VisitLocationIds, (SELECT STRING_AGG(w.LocationName, ', ') WITHIN GROUP (ORDER BY w.LocationName) FROM dbo.EmployeeWorkLocation x JOIN dbo.WorkLocationMaster w ON w.LocationId = x.LocationId WHERE x.EmployeeId = e.EmployeeId AND {VISIT}) AS VisitLocationNames, e.ReportingManagerId, mgr.EmployeeName AS ReportingManagerName, e.EmploymentType, e.GradeLevel, e.CostCenterId, cc.Name AS CostCenterName, e.CandidateId, cand.CandidateCode AS CandidateCode, cand.CandidateName AS CandidateName, e.BankName, e.BankAccountNumber, e.BankIFSC, e.PAN, e.Aadhaar, e.UAN, e.ESICNumber, e.PFNumber, e.NomineeName, e.NomineeRelationship, e.NomineeContact, e.CTCAmount, e.CTCFrequency, e.SalaryStructureCode, e.IsActive, e.CreatedBy, e.CreatedAt, e.UpdatedBy, e.UpdatedAt, (SELECT COUNT(*) FROM dbo.EmployeeDocuments d WHERE d.EmployeeId = e.EmployeeId) AS DocumentCount";
const { hasAccessType, kindSql, hasPunchOutAtVisit } = require("../services/workLocationAccess");
const selectColumns = async (pool) => { const h = await hasAccessType(pool); return SELECT_COLUMNS_TPL.replaceAll("{PUNCH}", kindSql(h, "Punch")).replaceAll("{VISIT}", kindSql(h, "Visit")); };
// Face registration state per employee (Pending first), once migration 692 has created the table.
const FACE_STATUS_SQL = ", (SELECT TOP 1 f.Status FROM dbo.EmployeeFaceTemplate f WHERE f.EmployeeId = e.EmployeeId AND f.Status IN (N'Pending', N'Active') ORDER BY CASE f.Status WHEN N'Pending' THEN 0 ELSE 1 END) AS FaceStatus";
let faceTable = false;
const faceCols = async (pool) => {
  if (!faceTable) faceTable = !!(await pool.request().query("SELECT OBJECT_ID('dbo.EmployeeFaceTemplate', 'U') AS t")).recordset[0].t;
  return faceTable ? FACE_STATUS_SQL : "";
};
const weekOff = require("../services/weekOff");
const weekOffCols = async (pool) => ((await weekOff.hasWeekOff(pool)) ? ", e.WeekOffDays" : "") + ((await weekOff.hasFlexible(pool)) ? ", e.FlexibleWeekOff" : "")
  + ((await hasPunchOutAtVisit(pool)) ? ", e.PunchOutAtVisit" : "")
  + ((await hasShiftCol(pool)) ? ", e.ShiftId" : "");
// Migration 769: the employee's shift (late In / early Out marking). Left alone when absent / before the migration.
let shiftCol = null;
async function hasShiftCol(pool) {
  if (shiftCol == null) shiftCol = !!(await pool.request().query("SELECT COL_LENGTH('dbo.EmployeeMaster', 'ShiftId') AS c")).recordset[0].c;
  return shiftCol;
}
async function saveShift(tx, employeeId, value) {
  if (value === undefined || !(await hasShiftCol(tx))) return;
  const id = value === null || value === "" ? null : Number(value);
  await tx.request().input("Id", sql.Int, employeeId).input("S", sql.Int, Number.isInteger(id) ? id : null)
    .query("UPDATE dbo.EmployeeMaster SET ShiftId = @S WHERE EmployeeId = @Id");
}
// Migration 757: HR lets the employee Punch Out at a Visit Office. Left alone when absent / before the migration.
async function savePunchOutAtVisit(tx, employeeId, value) {
  if (value === undefined || !(await hasPunchOutAtVisit(tx))) return;
  await tx.request().input("Id", sql.Int, employeeId).input("V", sql.Bit, !!value).query("UPDATE dbo.EmployeeMaster SET PunchOutAtVisit = @V WHERE EmployeeId = @Id");
}
// Week-off days are saved on their own so the form keeps working before migration 746 runs. Left alone when absent.
// Flexible (migration 753): the employee picks the day each week on the portal; HR days are not used.
async function saveWeekOff(tx, employeeId, value, flexible) {
  const flex = flexible !== undefined && (await weekOff.hasFlexible(tx));
  if (flex) await tx.request().input("Id", sql.Int, employeeId).input("F", sql.Bit, !!flexible)
    .query("UPDATE dbo.EmployeeMaster SET FlexibleWeekOff = @F WHERE EmployeeId = @Id");
  if (value === undefined || !(await weekOff.hasWeekOff(tx))) return;
  if (flex && flexible) return; // the HR days are kept but not used while flexible
  const v = weekOff.clean(value);
  await tx.request().input("Id", sql.Int, employeeId).input("W", sql.NVarChar(20), v)
    .query("UPDATE dbo.EmployeeMaster SET WeekOffDays = @W WHERE EmployeeId = @Id");
}


// Rolls a transaction back without letting a failed rollback replace the ORIGINAL error: when SQL Server has already
// aborted the transaction (a deadlock victim, say) rollback() throws "Transaction has been aborted", which used to be
// the only thing the user ever saw.
async function safeRollback(tx) {
  try { await tx.rollback(); } catch { /* already aborted */ }
}

// The list carries pay, bank and identity details. Employee Master's view right gets it in full. The HR dashboard and
// Salary Calculation also read it (CTC, structure, and whether bank / PAN / UAN are entered), so those rights get it
// with the numbers hidden and the personal details left out. Nobody else does; pickers use /options.
const HIDDEN = "Hidden"; // still tells "entered" from "missing"
const NUMBERS = ["BankAccountNumber", "BankIFSC", "PAN", "Aadhaar", "UAN", "ESICNumber", "PFNumber"];
const PERSONAL = ["Address", "Mobile", "Email", "EmergencyContactName", "EmergencyContactPhone", "NomineeName", "NomineeRelationship", "NomineeContact", "BankName", "PhotoBase64"];
const limitRow = (r) => ({
  ...r,
  ...Object.fromEntries(NUMBERS.map((k) => [k, String(r[k] ?? "").trim() ? HIDDEN : null])),
  ...Object.fromEntries(PERSONAL.map((k) => [k, null])),
});
const listCache = cache("employee-master", 300);
const listRight = requireAnyPageRight(["employee-master", "hr-payroll-dashboard", "salary-calculation"], "view");
async function listAccess(req, res, next) {
  try {
    if (await hasAnyPageAction(req, "employee-master", ["view"])) return listCache(req, res, next);
    const send = res.json.bind(res);
    res.json = (d) => send(Array.isArray(d) ? d.map(limitRow) : Array.isArray(d?.rows) ? { ...d, rows: d.rows.map(limitRow) } : d);
    return next();
  } catch (err) {
    console.error("[employee-master] list access:", err.message);
    return res.status(500).json({ error: "Permission check error" });
  }
}
router.get("/", listRight, listAccess, async (req, res) => {
  try {
    const pool = getPool();
    const FROM = " FROM dbo.EmployeeMaster e " +
      "LEFT JOIN dbo.EmployeeMaster mgr ON mgr.EmployeeId = e.ReportingManagerId " +
      "LEFT JOIN dbo.CostCenter cc ON cc.CostCenterId = e.CostCenterId " +
      "LEFT JOIN dbo.enterprise comp ON comp.id = e.CompanyId " +
      "LEFT JOIN dbo.CandidateMaster cand ON cand.CandidateId = e.CandidateId ";
    const paging = require("../lib/paging");
    const p = paging.pageOf(req.query);
    if (p) {
      // One page (server-side search / company / Active–Inactive / sort), plus the stats strip and company counts.
      const status = ["active", "inactive", "all"].includes(String(req.query.status)) ? String(req.query.status) : "all";
      const company = String(req.query.company || "");
      const where = `WHERE (@Q IS NULL OR LOWER(e.EmployeeCode) LIKE @Q OR LOWER(e.EmployeeName) LIKE @Q OR LOWER(ISNULL(e.Email, '')) LIKE @Q
          OR LOWER(ISNULL(e.Mobile, '')) LIKE @Q OR LOWER(ISNULL(e.Department, '')) LIKE @Q OR LOWER(ISNULL(e.Designation, '')) LIKE @Q)
        AND (@Co = '' OR (@Co = N'No company' AND comp.name IS NULL) OR comp.name = @Co)`;
      const act = status === "active" ? " AND e.IsActive = 1" : status === "inactive" ? " AND e.IsActive = 0" : "";
      const pg = paging.sqlPage(p, { employeeCode: "e.EmployeeCode", employeeName: "e.EmployeeName", designation: "e.Designation",
        department: "e.Department", employmentType: "e.EmploymentType", isActive: "e.IsActive" }, "e.EmployeeName");
      const rq = () => pool.request().input("Q", sql.NVarChar(110), p.q ? `%${p.q}%` : null).input("Co", sql.NVarChar(200), company)
        .input("O", sql.Int, pg.offset).input("F", sql.Int, pg.fetch);
      const rows = (await rq().query("SELECT " + (await selectColumns(pool)) + (await faceCols(pool)) + (await weekOffCols(pool)) + FROM + where + act +
        ` ORDER BY ${pg.order}, e.EmployeeId OFFSET @O ROWS FETCH NEXT @F ROWS ONLY`)).recordset;
      const st = (await rq().query(`SELECT COUNT(*) AS allN, SUM(CASE WHEN e.IsActive = 1 THEN 1 ELSE 0 END) AS act,
          COUNT(DISTINCT NULLIF(LTRIM(RTRIM(e.Department)), '')) AS depts,
          SUM(CASE WHEN e.CTCAmount IS NOT NULL AND e.SalaryStructureCode IS NOT NULL THEN 1 ELSE 0 END) AS withCtc ${FROM} ${where}`)).recordset[0];
      const companies = (await pool.request().input("Q", sql.NVarChar(110), p.q ? `%${p.q}%` : null).input("Co", sql.NVarChar(200), "").query(
        `SELECT ISNULL(comp.name, N'No company') AS name, COUNT(*) AS n ${FROM} ${where} GROUP BY ISNULL(comp.name, N'No company')`)).recordset;
      const pr = require("../services/probation");
      const counts = { all: st.allN || 0, active: st.act || 0, inactive: (st.allN || 0) - (st.act || 0) };
      return res.json({
        rows: rows.map((r) => { const x = pr.status(r); return { ...r, ProbationUntil: x.until, OnProbation: x.onProbation }; }),
        total: status === "active" ? counts.active : status === "inactive" ? counts.inactive : counts.all, page: p.page, pageSize: p.pageSize, counts,
        stats: { total: counts.all, active: counts.active, inactive: counts.inactive, departments: st.depts || 0, withCtc: st.withCtc || 0 },
        companies: companies.map((c) => [c.name, c.n]),
      });
    }
    const result = await pool.request().query(
      "SELECT " + (await selectColumns(pool)) + (await faceCols(pool)) + (await weekOffCols(pool)) + FROM + "ORDER BY e.EmployeeName"
    );
    // Probation (services/probation.js): till when, and whether it is still running today.
    const pr = require("../services/probation");
    res.json(result.recordset.map((r) => { const p = pr.status(r); return { ...r, ProbationUntil: p.until, OnProbation: p.onProbation }; }));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/options", async (req, res) => {
  try {
    const pool = getPool();
    const result = await pool.request().query(
      "SELECT EmployeeId AS id, EmployeeName AS label, EmployeeCode AS code FROM dbo.EmployeeMaster WHERE IsActive = 1 ORDER BY EmployeeName"
    );
    res.json(result.recordset);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// The employee's offices: Punch (own office — In / Out allowed) and Visit (other offices they may visit for work).
// Each list replaces its saved set; a list left out of the body is left alone. An office in both lists stays Punch.
const cleanIds = (ids) => [...new Set(ids.map(Number).filter((n) => Number.isInteger(n) && n > 0))];
async function saveWorkLocations(tx, employeeId, punchIds, visitIds) {
  require("../services/attendanceMovement").forgetLocations(employeeId);
  const punch = Array.isArray(punchIds) ? cleanIds(punchIds) : null;
  if (punch) await saveKind(tx, employeeId, "Punch", punch);
  if (Array.isArray(visitIds)) {
    const own = punch ?? (await tx.request().input("E", sql.Int, employeeId)
      .query(`SELECT LocationId FROM dbo.EmployeeWorkLocation x WHERE EmployeeId = @E AND ${kindSql(await hasAccessType(tx), "Punch")}`)).recordset.map((r) => r.LocationId);
    await saveKind(tx, employeeId, "Visit", cleanIds(visitIds).filter((id) => !own.includes(id)));
  }
}
async function saveKind(tx, employeeId, kind, ids) {
  if (!(await hasAccessType(tx))) {
    if (kind === "Visit") return; // migration 745 not run yet: Visit offices can't be stored
    await tx.request().input("EmployeeId", sql.Int, employeeId).query("DELETE FROM dbo.EmployeeWorkLocation WHERE EmployeeId = @EmployeeId");
    for (const locId of ids) await tx.request().input("EmployeeId", sql.Int, employeeId).input("LocationId", sql.Int, locId)
      .query("INSERT INTO dbo.EmployeeWorkLocation (EmployeeId, LocationId) VALUES (@EmployeeId, @LocationId)");
    return;
  }
  await tx.request().input("EmployeeId", sql.Int, employeeId).input("K", sql.NVarChar(10), kind)
    .query("DELETE FROM dbo.EmployeeWorkLocation WHERE EmployeeId = @EmployeeId AND AccessType = @K");
  for (const locId of ids) {
    await tx.request().input("EmployeeId", sql.Int, employeeId).input("LocationId", sql.Int, locId).input("K", sql.NVarChar(10), kind)
      .query(`DELETE FROM dbo.EmployeeWorkLocation WHERE EmployeeId = @EmployeeId AND LocationId = @LocationId;
              INSERT INTO dbo.EmployeeWorkLocation (EmployeeId, LocationId, AccessType) VALUES (@EmployeeId, @LocationId, @K)`);
  }
}

function bindEmployeeFields(request, body) {
  return request
    .input("EmployeeCode", sql.NVarChar(30), body.EmployeeCode || null)
    .input("EmployeeName", sql.NVarChar(150), body.EmployeeName || null)
    .input("PhotoBase64", sql.NVarChar(sql.MAX), body.PhotoBase64 || null)
    .input("DateOfBirth", sql.Date, body.DateOfBirth || null)
    .input("Gender", sql.NVarChar(20), body.Gender || null)
    .input("Mobile", sql.NVarChar(20), body.Mobile || null)
    .input("Email", sql.NVarChar(150), body.Email || null)
    .input("Address", sql.NVarChar(500), body.Address || null)
    .input("EmergencyContactName", sql.NVarChar(150), body.EmergencyContactName || null)
    .input("EmergencyContactPhone", sql.NVarChar(20), body.EmergencyContactPhone || null)
    .input("JoiningDate", sql.Date, body.JoiningDate || null)
    .input("ConfirmationDate", sql.Date, body.ConfirmationDate || null)
    .input("CompanyId", sql.Int, body.CompanyId || null)
    .input("Department", sql.NVarChar(100), body.Department || null)
    .input("Designation", sql.NVarChar(100), body.Designation || null)
    .input("BranchLocation", sql.NVarChar(150), body.BranchLocation || null)
    .input("ReportingManagerId", sql.Int, body.ReportingManagerId || null)
    .input("EmploymentType", sql.NVarChar(30), body.EmploymentType || null)
    .input("GradeLevel", sql.NVarChar(50), body.GradeLevel || null)
    .input("CostCenterId", sql.Int, body.CostCenterId || null)
    .input("CandidateId", sql.Int, body.CandidateId || null)
    .input("BankName", sql.NVarChar(150), body.BankName || null)
    .input("BankAccountNumber", sql.NVarChar(40), body.BankAccountNumber || null)
    .input("BankIFSC", sql.NVarChar(20), body.BankIFSC || null)
    .input("PAN", sql.NVarChar(20), body.PAN || null)
    .input("Aadhaar", sql.NVarChar(20), body.Aadhaar || null)
    .input("UAN", sql.NVarChar(20), body.UAN || null)
    .input("ESICNumber", sql.NVarChar(30), body.ESICNumber || null)
    .input("PFNumber", sql.NVarChar(30), body.PFNumber || null)
    .input("NomineeName", sql.NVarChar(150), body.NomineeName || null)
    .input("NomineeRelationship", sql.NVarChar(50), body.NomineeRelationship || null)
    .input("NomineeContact", sql.NVarChar(20), body.NomineeContact || null)
    .input("CTCAmount", sql.Decimal(18, 2), body.CTCAmount === "" || body.CTCAmount == null ? null : Number(body.CTCAmount))
    .input("CTCFrequency", sql.NVarChar(10), body.CTCFrequency || null)
    .input("SalaryStructureCode", sql.NVarChar(30), body.SalaryStructureCode || null)
    .input("IsActive", sql.Bit, body.IsActive !== false ? 1 : 0);
}

// GET /next-code?companyId= — the Employee ID the next new employee of this company will get (preview only;
// the code is assigned again on save so two people adding at once never get the same one).
router.get("/next-code", requirePageRight("employee-master", "create"), async (req, res) => {
  try {
    res.json({ code: await nextEmployeeCode(getPool(), sql, Number(req.query.companyId) || null) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/", requirePageRight("employee-master", "create"), async (req, res) => {
  const EmployeeName = req.body.EmployeeName;
  if (!EmployeeName) return res.status(400).json({ error: "Employee Name is required" });
  if (!req.body.CompanyId) return res.status(400).json({ error: "Choose the company — the Employee ID is made from it" });
  try {
    const pool = getPool();
    const actor = (req.user && (req.user.name || req.user.email)) || null;
    const tx = pool.transaction();
    await tx.begin();
    let newId, EmployeeCode;
    try {
    // Employee ID is always generated here (company prefix + next number), never typed.
    EmployeeCode = await nextEmployeeCode(tx, sql, req.body.CompanyId);
    let request = tx.request();
    request = bindEmployeeFields(request, { ...req.body, EmployeeCode });
    const result = await request
      .input("CreatedBy", sql.NVarChar(150), actor)
      .query(
        "INSERT INTO dbo.EmployeeMaster (" +
        "EmployeeCode, EmployeeName, PhotoBase64, DateOfBirth, Gender, Mobile, Email, Address, " +
        "EmergencyContactName, EmergencyContactPhone, JoiningDate, ConfirmationDate, CompanyId, " +
        "Department, Designation, BranchLocation, ReportingManagerId, EmploymentType, GradeLevel, " +
        "CostCenterId, CandidateId, BankName, BankAccountNumber, BankIFSC, PAN, Aadhaar, UAN, ESICNumber, PFNumber, " +
        "NomineeName, NomineeRelationship, NomineeContact, CTCAmount, CTCFrequency, SalaryStructureCode, IsActive, CreatedBy, CreatedAt" +
        ") OUTPUT INSERTED.EmployeeId VALUES (" +
        "@EmployeeCode, @EmployeeName, @PhotoBase64, @DateOfBirth, @Gender, @Mobile, @Email, @Address, " +
        "@EmergencyContactName, @EmergencyContactPhone, @JoiningDate, @ConfirmationDate, @CompanyId, " +
        "@Department, @Designation, @BranchLocation, @ReportingManagerId, @EmploymentType, @GradeLevel, " +
        "@CostCenterId, @CandidateId, @BankName, @BankAccountNumber, @BankIFSC, @PAN, @Aadhaar, @UAN, @ESICNumber, @PFNumber, " +
        "@NomineeName, @NomineeRelationship, @NomineeContact, @CTCAmount, @CTCFrequency, @SalaryStructureCode, @IsActive, @CreatedBy, SYSDATETIME())"
      );
    newId = result.recordset[0].EmployeeId;
    await saveWorkLocations(tx, newId, req.body.WorkLocationIds, req.body.VisitLocationIds);
    await saveWeekOff(tx, newId, req.body.WeekOffDays, req.body.FlexibleWeekOff);
    await savePunchOutAtVisit(tx, newId, req.body.PunchOutAtVisit);
    await saveShift(tx, newId, req.body.ShiftId);
    await createEmployeeAccountHead(tx, newId, headFields(req.body), actor);
    await tx.commit();
    } catch (e) { await safeRollback(tx); throw e; }
    await bumpCacheVersion("employee-master");
    await bumpCacheVersion("account-head-master");
    res.json({ message: `Employee added — ${EmployeeCode}`, id: newId, code: EmployeeCode });
  } catch (err) {
    if (err.number === 2627 || err.number === 2601) {
      if (/UQ_EmployeeMaster_CandidateId/i.test(err.message || "")) {
        return res.status(409).json({ error: "This candidate has already been added as an employee" });
      }
      return res.status(409).json({ error: "An employee with this Employee Code already exists" });
    }
    res.status(500).json({ error: err.message });
  }
});

router.put("/:id", requirePageRight("employee-master", "edit"), async (req, res) => {
  const EmployeeCode = req.body.EmployeeCode;
  const EmployeeName = req.body.EmployeeName;
  if (!EmployeeCode || !EmployeeName)
    return res.status(400).json({ error: "Employee Code and Employee Name are required" });
  try {
    const id = parseInt(req.params.id, 10);
    if (isNaN(id)) return res.status(400).json({ error: "Invalid ID" });
    if (req.body.ReportingManagerId && Number(req.body.ReportingManagerId) === id)
      return res.status(400).json({ error: "An employee cannot report to themselves" });
    const pool = getPool();
    const actor = (req.user && (req.user.name || req.user.email)) || null;
    const tx = pool.transaction();
    await tx.begin();
    try {
    let request = tx.request().input("EmployeeId", sql.Int, id);
    request = bindEmployeeFields(request, req.body);
    const upd = await request
      .input("UpdatedBy", sql.NVarChar(150), actor)
      .query(
        "UPDATE dbo.EmployeeMaster SET " +
        "EmployeeCode = @EmployeeCode, EmployeeName = @EmployeeName, PhotoBase64 = @PhotoBase64, " +
        "DateOfBirth = @DateOfBirth, Gender = @Gender, Mobile = @Mobile, Email = @Email, Address = @Address, " +
        "EmergencyContactName = @EmergencyContactName, EmergencyContactPhone = @EmergencyContactPhone, " +
        "JoiningDate = @JoiningDate, ConfirmationDate = @ConfirmationDate, CompanyId = @CompanyId, " +
        "Department = @Department, Designation = @Designation, BranchLocation = @BranchLocation, " +
        "ReportingManagerId = @ReportingManagerId, EmploymentType = @EmploymentType, GradeLevel = @GradeLevel, " +
        "CostCenterId = @CostCenterId, CandidateId = @CandidateId, BankName = @BankName, BankAccountNumber = @BankAccountNumber, BankIFSC = @BankIFSC, " +
        "PAN = @PAN, Aadhaar = @Aadhaar, UAN = @UAN, ESICNumber = @ESICNumber, PFNumber = @PFNumber, " +
        "NomineeName = @NomineeName, NomineeRelationship = @NomineeRelationship, NomineeContact = @NomineeContact, " +
        "CTCAmount = @CTCAmount, CTCFrequency = @CTCFrequency, SalaryStructureCode = @SalaryStructureCode, " +
        "IsActive = @IsActive, UpdatedBy = @UpdatedBy, UpdatedAt = SYSDATETIME() " +
        "WHERE EmployeeId = @EmployeeId"
      );
    if (upd.rowsAffected[0] > 0) {
      await syncEmployeeAccountHead(tx, id, headFields(req.body), actor);
      await saveWorkLocations(tx, id, req.body.WorkLocationIds, req.body.VisitLocationIds);
      await saveWeekOff(tx, id, req.body.WeekOffDays, req.body.FlexibleWeekOff);
      await savePunchOutAtVisit(tx, id, req.body.PunchOutAtVisit);
      await saveShift(tx, id, req.body.ShiftId);
    }
    await tx.commit();
    } catch (e) { await safeRollback(tx); throw e; }
    // Employee made inactive (left the company): their punch photos are no longer needed.
    if (req.body.IsActive === false || req.body.IsActive === 0) {
      await require("../services/punchPhotos").purgeAll(pool, id).catch((e) => console.warn("[employee-master] photo cleanup:", e.message));
    }
    await bumpCacheVersion("employee-master");
    await bumpCacheVersion("account-head-master");
    res.json({ message: "Employee updated" });
  } catch (err) {
    if (err.number === 2627 || err.number === 2601) {
      if (/UQ_EmployeeMaster_CandidateId/i.test(err.message || "")) {
        return res.status(409).json({ error: "This candidate has already been added as an employee" });
      }
      return res.status(409).json({ error: "An employee with this Employee Code already exists" });
    }
    res.status(500).json({ error: err.message });
  }
});

router.delete("/:id", requirePageRight("employee-master", "delete"), async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (isNaN(id)) return res.status(400).json({ error: "Invalid ID" });
    const pool = getPool();
    // Removing the employee's Account Head touches many tables' foreign keys, so under load this transaction can be
    // chosen as a deadlock victim (1205) — that is "run it again", not a failure: retry a few times.
    for (let attempt = 1; ; attempt++) {
      try {
        return await deleteEmployeeOnce(pool, id, res);
      } catch (e) {
        if (e.number === 1205 && attempt < 4) { await new Promise((r) => setTimeout(r, 150 * attempt)); continue; }
        throw e;
      }
    }
  } catch (err) {
    if (err.number === 547) {
      return res.status(409).json({ error: "This employee can't be deleted — their account head is already used in ledger, payroll or payment entries." });
    }
    res.status(500).json({ error: err.message });
  }
});

async function deleteEmployeeOnce(pool, id, res) {
  {
    const tx = pool.transaction();
    await tx.begin();
    try {
      const cur = await tx.request().input("EmployeeId", sql.Int, id)
        .query("SELECT AccountHeadId FROM dbo.EmployeeMaster WHERE EmployeeId = @EmployeeId");
      if (!cur.recordset.length) { await safeRollback(tx); return res.status(404).json({ error: "Employee not found" }); }
      const headId = cur.recordset[0].AccountHeadId;
      await tx.request().input("EmployeeId", sql.Int, id)
        .query("UPDATE dbo.EmployeeMaster SET ReportingManagerId = NULL WHERE ReportingManagerId = @EmployeeId");
      await require("../services/punchPhotos").purgeAll(tx, id);
      await tx.request().input("EmployeeId", sql.Int, id)
        .query("DELETE FROM dbo.EmployeeMaster WHERE EmployeeId = @EmployeeId");
      // The employee's Account Head goes with it (hard delete) -- in the same
      // transaction, so a head already used by a ledger/payment blocks the
      // whole delete instead of leaving an orphan or a dangling reference.
      await deleteAccountHeadById(tx, headId);
      await tx.commit();
    } catch (e) { await safeRollback(tx); throw e; }
    await bumpCacheVersion("employee-master");
    await bumpCacheVersion("account-head-master");
    return res.json({ message: "Employee deleted" });
  }
}

// ── Where the employee is now (Super Admin only) ──
// Only while the employee is on duty: between today's Punch In and Punch Out. Before Punch In, after Punch Out, or a
// session left open past STALE_HOURS, nothing is shown. The location is the latest reliable point the Employee Portal
// app sent after Punch In (EmployeeLocationPoint), else the Punch In location. Never guessed.
const { superAdminOnly } = require("../middleware/role");
const LIVE_STALE_HOURS = 18;
router.get("/:id/live-location", superAdminOnly, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "Invalid employee" });
  try {
    const pool = getPool();
    const att = (await pool.request().input("E", sql.Int, id).query(`
      SELECT TOP 1 a.AttendanceId, a.AttendanceDate, a.InTime, a.OutTime,
             CAST(a.InLatitude AS FLOAT) AS InLat, CAST(a.InLongitude AS FLOAT) AS InLng, a.InAccuracyM
      FROM dbo.EmployeeAttendance a
      WHERE a.EmployeeId = @E AND a.AttendanceDate = CAST(DATEADD(MINUTE, 330, SYSUTCDATETIME()) AS DATE)
      ORDER BY a.AttendanceId DESC`)).recordset[0];
    const iso = (d) => (d ? new Date(d).toISOString() : null);
    if (!att) return res.json({ status: "Not on duty", message: "Not punched in today. The location is shown only between Punch In and Punch Out." });
    if (att.OutTime) return res.json({ status: "Punched out", punchIn: iso(att.InTime), punchOut: iso(att.OutTime), message: "Punched out — the location is no longer shown after Punch Out." });
    if (Date.now() - new Date(att.InTime).getTime() > LIVE_STALE_HOURS * 3_600_000)
      return res.json({ status: "Not on duty", punchIn: iso(att.InTime), message: "Punch out missing from a long session — not treated as on duty." });

    let point = null;
    const hasPoints = (await pool.request().query("SELECT OBJECT_ID('dbo.EmployeeLocationPoint', 'U') AS t")).recordset[0].t;
    if (hasPoints) {
      point = (await pool.request().input("A", sql.Int, att.AttendanceId).input("In", sql.DateTime2, att.InTime).query(`
        SELECT TOP 1 CAST(p.Lat AS FLOAT) AS Lat, CAST(p.Lng AS FLOAT) AS Lng, p.AccuracyM, p.PointAt, p.Result, p.DistanceM, w.LocationName
        FROM dbo.EmployeeLocationPoint p LEFT JOIN dbo.WorkLocationMaster w ON w.LocationId = p.LocationId
        WHERE p.AttendanceId = @A AND p.PointAt >= @In AND p.Result NOT IN (N'LowAccuracy', N'Jump', N'Ignored')
        ORDER BY p.PointAt DESC, p.PointId DESC`)).recordset[0] || null;
    }
    const live = point ? { lat: point.Lat, lng: point.Lng, accuracyM: point.AccuracyM == null ? null : Number(point.AccuracyM), at: iso(point.PointAt), source: "App location",
      result: point.Result, nearest: point.LocationName || null, distanceM: point.DistanceM == null ? null : Number(point.DistanceM) } : null;
    const inn = att.InLat != null ? { lat: att.InLat, lng: att.InLng, accuracyM: att.InAccuracyM, at: iso(att.InTime), source: "Punch in" } : null;
    const best = live ?? inn;
    if (!best) return res.json({ status: "On duty", punchIn: iso(att.InTime), message: "On duty, but no location has been recorded yet." });
    res.json({ status: "On duty", location: best, punchIn: iso(att.InTime), punchOut: null });
  } catch (err) {
    console.error("[employee-master] GET /:id/live-location:", err.message);
    res.status(500).json({ error: err.message });
  }
});

router.get("/:id/documents", requirePageRight("employee-master", "view"), async (req, res) => {
  const employeeId = parseInt(req.params.id, 10);
  if (!Number.isFinite(employeeId)) return res.status(400).json({ error: "Invalid id" });
  try {
    const pool = getPool();
    const result = await pool.request().input("EmployeeId", sql.Int, employeeId).query(
      "SELECT AttachmentId, EmployeeId, DocType, FileName, MimeType, FileSize, UploadedBy, UploadedAt " +
      "FROM dbo.EmployeeDocuments WHERE EmployeeId = @EmployeeId ORDER BY UploadedAt DESC"
    );
    res.json(result.recordset);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/:id/documents", requirePageRight("employee-master", "edit"), upload.single("file"), async (req, res) => {
  const employeeId = parseInt(req.params.id, 10);
  const actor = (req.user && (req.user.email || req.user.name)) || "system";
  if (!Number.isFinite(employeeId)) return res.status(400).json({ error: "Invalid id" });
  if (!req.file) return res.status(400).json({ error: "No file uploaded" });
  try {
    const pool = getPool();
    const empRes = await pool.request().input("EmployeeId", sql.Int, employeeId)
      .query("SELECT EmployeeId FROM dbo.EmployeeMaster WHERE EmployeeId = @EmployeeId");
    if (!empRes.recordset[0]) return res.status(404).json({ error: "Employee not found" });

    const insertRes = await pool
      .request()
      .input("EmployeeId", sql.Int, employeeId)
      .input("DocType", sql.NVarChar(30), req.body.docType || "Other")
      .input("FileName", sql.NVarChar(255), req.file.originalname)
      .input("MimeType", sql.NVarChar(100), req.file.mimetype)
      .input("FileSize", sql.Int, req.file.size)
      .input("FileData", sql.VarBinary(sql.MAX), req.file.buffer)
      .input("UploadedBy", sql.NVarChar(150), actor)
      .query(
        "INSERT INTO dbo.EmployeeDocuments (EmployeeId, DocType, FileName, MimeType, FileSize, FileData, UploadedBy) " +
        "OUTPUT INSERTED.AttachmentId VALUES (@EmployeeId, @DocType, @FileName, @MimeType, @FileSize, @FileData, @UploadedBy)"
      );
    const attachId = insertRes.recordset[0].AttachmentId;
    await bumpCacheVersion("employee-master");
    res.status(201).json({ attachmentId: attachId, fileName: req.file.originalname });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/document/:attachId", requirePageRight("employee-master", "view"), async (req, res) => {
  const attachId = parseInt(req.params.attachId, 10);
  if (!Number.isFinite(attachId)) return res.status(400).json({ error: "Invalid id" });
  try {
    const pool = getPool();
    const result = await pool.request().input("AttachmentId", sql.Int, attachId)
      .query("SELECT FileName, MimeType, FileData FROM dbo.EmployeeDocuments WHERE AttachmentId = @AttachmentId");
    const attachment = result.recordset[0];
    if (!attachment) return res.status(404).json({ error: "Attachment not found" });
    res.setHeader("Content-Type", attachment.MimeType || "application/octet-stream");
    res.setHeader("Content-Disposition", "inline; filename=\"" + encodeURIComponent(attachment.FileName) + "\"");
    res.setHeader("Cache-Control", "private, max-age=3600");
    res.send(attachment.FileData);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete("/document/:attachId", requirePageRight("employee-master", "edit"), async (req, res) => {
  const attachId = parseInt(req.params.attachId, 10);
  if (!Number.isFinite(attachId)) return res.status(400).json({ error: "Invalid id" });
  try {
    const pool = getPool();
    const delResult = await pool.request().input("AttachmentId", sql.Int, attachId)
      .query("DELETE FROM dbo.EmployeeDocuments WHERE AttachmentId = @AttachmentId");
    if (delResult.rowsAffected[0] === 0)
      return res.status(404).json({ error: "Attachment not found" });
    await bumpCacheVersion("employee-master");
    res.json({ message: "Document removed" });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET the calculated salary breakup for one employee, using their own
// CTC + the Salary Structure version applicable on `asOfDate` (default
// today) -- spec 6's ad-hoc "Employee Salary Details", no payroll run
// required. Reuses the exact same formula engine Payroll Run uses.
router.get("/:id/salary-breakup", requirePageRight("employee-master", "view"), async (req, res) => {
  const employeeId = parseInt(req.params.id, 10);
  if (!Number.isFinite(employeeId)) return res.status(400).json({ error: "Invalid id" });
  try {
    const pool = getPool();
    const empRes = await pool.request().input("Id", sql.Int, employeeId)
      .query("SELECT EmployeeId, EmployeeName, CTCAmount, CTCFrequency, SalaryStructureCode FROM dbo.EmployeeMaster WHERE EmployeeId = @Id");
    const emp = empRes.recordset[0];
    if (!emp) return res.status(404).json({ error: "Employee not found" });
    if (emp.CTCAmount == null || !emp.CTCFrequency) {
      return res.status(400).json({ error: "Employee does not have a CTC configured" });
    }
    if (!emp.SalaryStructureCode) {
      return res.status(400).json({ error: "Employee does not have a Salary Structure assigned" });
    }

    const asOfDate = req.query.asOfDate ? new Date(String(req.query.asOfDate)) : new Date();
    const versionsRes = await pool.request().input("Code", sql.NVarChar(30), emp.SalaryStructureCode)
      .query(`${salaryStructureRoutes.HEADER_SELECT} WHERE s.Code = @Code`);
    const structure = pickStructureVersion(versionsRes.recordset, asOfDate);
    if (!structure) {
      return res.status(400).json({
        error: `No active Salary Structure version found for code "${emp.SalaryStructureCode}" as of ${asOfDate.toISOString().slice(0, 10)}`,
      });
    }

    const linesRes = await pool.request().input("Id", sql.Int, structure.SalaryStructureId)
      .query(`${salaryStructureRoutes.LINES_SELECT} WHERE l.SalaryStructureId = @Id ORDER BY l.Sequence, l.LineId`);
    const { engineLines } = await salaryStructureRoutes.buildEngineLines(pool, linesRes.recordset);

    const result = calculateStructure(engineLines, Number(emp.CTCAmount), emp.CTCFrequency, structure.CTCFrequency);
    const mismatch = ctcMismatch(result, structure.CTCFrequency);
    res.json({
      warnings: mismatch ? [mismatch] : [],
      EmployeeId: emp.EmployeeId,
      EmployeeName: emp.EmployeeName,
      SalaryStructureId: structure.SalaryStructureId,
      SalaryStructureName: structure.Name,
      SalaryStructureVersion: structure.Version,
      ...result,
    });
  } catch (err) {
    console.error("[employee-master] GET /salary-breakup error:", err.message);
    res.status(500).json({ error: err.message });
  }
});


// What attendance & leave would take off this employee's pay in the month of the date. Saves nothing: the real deduction is
// made in Payroll Run. Same steps and default per-day basis as a new run.
router.get("/:id/attendance-preview", requirePageRight("employee-master", "view"), async (req, res) => {
  const employeeId = parseInt(req.params.id, 10);
  const day = String(req.query.asOfDate || new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10));
  if (!Number.isFinite(employeeId)) return res.status(400).json({ error: "Invalid id" });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(Date.parse(day))) return res.status(400).json({ error: "Invalid date" });
  try {
    const pool = getPool();
    const run = { PeriodYear: Number(day.slice(0, 4)), PeriodMonth: Number(day.slice(5, 7)), PerDayBasis: "MonthDays", WorkHoursPerDay: 8 };
    const emp = (await pool.request().input("Id", sql.Int, employeeId)
      .query("SELECT CTCAmount, CTCFrequency, SalaryStructureCode FROM dbo.EmployeeMaster WHERE EmployeeId = @Id")).recordset[0];
    if (!emp) return res.status(404).json({ error: "Employee not found" });
    if (emp.CTCAmount == null || !emp.CTCFrequency) return res.status(400).json({ error: "Employee does not have a CTC configured" });
    if (!emp.SalaryStructureCode) return res.status(400).json({ error: "Employee does not have a Salary Structure assigned" });
    const work = await employment.forEmployee(pool, run, employeeId);
    if (!work.include) return res.status(400).json({ error: work.reason });
    const { to } = employment.period(run);
    const versions = (await pool.request().input("Code", sql.NVarChar(30), emp.SalaryStructureCode).query(`${salaryStructureRoutes.HEADER_SELECT} WHERE s.Code = @Code`)).recordset;
    const structure = pickStructureVersion(versions, new Date(to));
    if (!structure) return res.status(400).json({ error: `No active Salary Structure version found for code "${emp.SalaryStructureCode}" as of ${to}` });
    const lines = (await pool.request().input("Id", sql.Int, structure.SalaryStructureId).query(`${salaryStructureRoutes.LINES_SELECT} WHERE l.SalaryStructureId = @Id ORDER BY l.Sequence, l.LineId`)).recordset;
    const { engineLines } = await salaryStructureRoutes.buildEngineLines(pool, lines);
    const calc = calculateStructure(engineLines, Number(emp.CTCAmount), emp.CTCFrequency, structure.CTCFrequency, { proration: work.factor });
    if (!calc.valid) return res.status(400).json({ error: calc.errors.map((e) => e.message).join("; ") });
    const { items, rates } = await deductions.detect(pool, run, employeeId, calc.totals.FullMonthGross, work);
    const month = employment.period(run);
    const withExtras = await extras.ready(pool);
    const extra = (withExtras ? await extras.records(pool, { ...month, employeeId, inAnyRun: true }) : []).map((x) => extras.price(run, rates, x));
    const waiting = withExtras ? (await extras.records(pool, { ...month, employeeId, status: "Pending" })).length : 0;
    const recover = (await loans.forRun(pool, run, employeeId)).get(employeeId) || [];
    res.json({
      recoveries: recover.map((x) => ({ title: loans.lineOf(x).HeadName, amount: x.Amount })),
      extras: extras.lines(extra).map((l) => ({ title: l.HeadName, amount: l.Amount })), extrasWaiting: waiting,
      month: run.PeriodMonth, year: run.PeriodYear, paidFrom: work.from, paidTo: work.to,
      gross: calc.totals.GrossSalary, structureDeduction: calc.totals.GrossSalary - calc.totals.NetSalary, net: calc.totals.NetSalary, perDay: rates.perDay,
      items: items.filter((i) => i.amount > 0).sort((a, b) => deductions.CATEGORIES.indexOf(a.category) - deductions.CATEGORIES.indexOf(b.category))
        .map((i) => ({ category: i.category, title: i.title, days: i.days, minutes: i.minutes, amount: i.amount, dates: [...new Set((i.detail.dates || []).filter((d) => d.days !== 0 && d.unpaid !== 0).map((d) => d.date))] })),
    });
  } catch (err) {
    console.error("[employee-master] GET /attendance-preview error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// ── Face registration (Employee Master › Face Registration) ──────────────────
// HR captures 3–5 webcam photos with the employee present and their consent; the server builds an encrypted template.
const faceDone = (res, out) => { bumpCacheVersion("employee-master").catch(() => {}); res.json(out); };
const faceFail = (res, err, where) => {
  if (err instanceof faceSvc.VerifyError) return res.status(err.status).json({ error: err.message, problems: err.problems });
  console.error(`[employee-master] ${where}:`, err.message);
  return res.status(500).json({ error: "Face registration failed" });
};
const empId = (req) => { const n = Number(req.params.id); return Number.isInteger(n) && n > 0 ? n : null; };
router.get("/:id/face", requireAnyPageRight(["employee-master", "employee-portal-access"], "view"), async (req, res) => {
  if (!empId(req)) return res.status(400).json({ error: "Invalid employee" });
  try { res.json(await faceSvc.status(getPool(), empId(req))); } catch (e) { faceFail(res, e, "face status"); }
});
router.post("/:id/face/enroll", requireAnyPageRight(["employee-master", "employee-portal-access"], "edit"), async (req, res) => {
  if (!empId(req)) return res.status(400).json({ error: "Invalid employee" });
  try { faceDone(res, await faceSvc.enroll(getPool(), empId(req), req.body || {}, req.user?.userId || null, req.ip)); } catch (e) { faceFail(res, e, "face enroll"); }
});
router.get("/:id/face/review-photo/:tid", requireAnyPageRight(["employee-master", "employee-portal-access"], "view"), async (req, res) => {
  if (!empId(req)) return res.status(400).json({ error: "Invalid employee" });
  try { res.json({ photo: await faceSvc.reviewPhoto(getPool(), empId(req), Number(req.params.tid)) }); } catch (e) { faceFail(res, e, "face review photo"); }
});
router.post("/:id/face/approve", requireAnyPageRight(["employee-master", "employee-portal-access"], "edit"), async (req, res) => {
  if (!empId(req)) return res.status(400).json({ error: "Invalid employee" });
  try { faceDone(res, await faceSvc.approve(getPool(), empId(req), Number(req.body?.templateId), req.user?.userId || null)); } catch (e) { faceFail(res, e, "face approve"); }
});
router.post("/:id/face/reject", requireAnyPageRight(["employee-master", "employee-portal-access"], "edit"), async (req, res) => {
  if (!empId(req)) return res.status(400).json({ error: "Invalid employee" });
  try { faceDone(res, await faceSvc.reject(getPool(), empId(req), Number(req.body?.templateId), req.body?.reason, req.user?.userId || null)); } catch (e) { faceFail(res, e, "face reject"); }
});
router.post("/:id/face/revoke", requireAnyPageRight(["employee-master", "employee-portal-access"], "edit"), async (req, res) => {
  if (!empId(req)) return res.status(400).json({ error: "Invalid employee" });
  try { faceDone(res, await faceSvc.revoke(getPool(), empId(req), req.body?.reason, req.user?.userId || null)); } catch (e) { faceFail(res, e, "face revoke"); }
});
router.put("/:id/face/exempt", requireAnyPageRight(["employee-master", "employee-portal-access"], "edit"), async (req, res) => {
  if (!empId(req)) return res.status(400).json({ error: "Invalid employee" });
  try { faceDone(res, await faceSvc.setExempt(getPool(), empId(req), !!req.body?.exempt, req.body?.reason)); } catch (e) { faceFail(res, e, "face exempt"); }
});

module.exports = router;
