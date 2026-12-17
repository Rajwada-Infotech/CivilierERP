/**
 * Appointment Letters (migration 759): active employees who have completed 6 months since joining, the editable
 * {{Placeholder}} template, and generating a letter (number + date recorded once; reprints reuse them).
 */
const express = require("express");
const router = express.Router();
const apiRateLimit = require("../middleware/apiRateLimit");
const { requirePageRight } = require("../middleware/requirePageRight");
const { getPool, sql } = require("../db");
router.use(apiRateLimit);

const PAGE = "appointment-letter";
// HR Policy Settings → "Appointment letter after" (services/hrSettings.js).
const monthsDone = () => require("../services/hrSettings").get("appointmentLetterMonths");
// Until migration 759 runs the letter tables are missing: the list still works, generating says what is needed.
let tablesKnown = false;
const hasTables = async (pool) => tablesKnown || (tablesKnown = !!(await pool.request().query(
  "SELECT CASE WHEN OBJECT_ID('dbo.EmployeeAppointmentLetter', 'U') IS NOT NULL AND OBJECT_ID('dbo.AppointmentLetterTemplate', 'U') IS NOT NULL THEN 1 ELSE 0 END AS ok")).recordset[0].ok);
let designKnown = false;
const hasDesign = async (pool) => designKnown || (designKnown = !!(await pool.request().query("SELECT COL_LENGTH('dbo.AppointmentLetterTemplate', 'Design') AS c")).recordset[0].c);
const NOT_READY = "Appointment letters aren't set up on this server yet (database migration 759). Ask the administrator to run it.";
const actorOf = (req) => req.user?.email || req.user?.name || null;

// The letter body only: the letterhead, title, Ref / Date, signature and acceptance come from the design settings.
const DEFAULT_TEMPLATE = `To,
**{{EmployeeName}}** ({{EmployeeCode}})
{{Address}}

Dear {{EmployeeName}},

**Subject: Appointment as {{Designation}}**

With reference to your joining on {{JoiningDate}} and your performance during the probation period, we are pleased to confirm your appointment with **{{CompanyName}}** as **{{Designation}}** in the **{{Department}}** department, with effect from {{ConfirmationDate}}.

Your place of work will be {{WorkLocation}}, and you will report to {{ReportingManager}}. Your compensation will be ₹ {{CTC}} ({{CTCFrequency}}), as per the company's salary structure.

You will be governed by the rules, policies and service conditions of the company in force from time to time.

Please sign and return the duplicate copy of this letter as a token of your acceptance.

We wish you a long and successful career with us.`;

/** Active employees who joined at least 6 months ago, with their letter (if generated). */
router.get("/eligible", requirePageRight(PAGE, "view"), async (req, res) => {
  try {
    const ready = await hasTables(getPool());
    const r = await getPool().request().input("M", sql.Int, monthsDone()).query(`
      SELECT e.EmployeeId, e.CompanyId, e.EmployeeCode, e.EmployeeName, e.Address, e.Designation, e.Department, e.JoiningDate, e.ConfirmationDate,
             e.EmploymentType, e.CTCAmount, e.CTCFrequency, comp.name AS CompanyName, mgr.EmployeeName AS ReportingManager,
             (SELECT STRING_AGG(w.LocationName, ', ') FROM dbo.EmployeeWorkLocation x JOIN dbo.WorkLocationMaster w ON w.LocationId = x.LocationId
               WHERE x.EmployeeId = e.EmployeeId AND (COL_LENGTH('dbo.EmployeeWorkLocation', 'AccessType') IS NULL OR x.AccessType = N'Punch')) AS WorkLocation,
             DATEDIFF(MONTH, e.JoiningDate, CAST(SYSDATETIME() AS DATE)) - CASE WHEN DAY(CAST(SYSDATETIME() AS DATE)) < DAY(e.JoiningDate) THEN 1 ELSE 0 END AS MonthsDone,
             ${ready ? "l.LetterNo, l.LetterDate, l.GeneratedBy, l.GeneratedAt" : "NULL AS LetterNo, NULL AS LetterDate, NULL AS GeneratedBy, NULL AS GeneratedAt"}
      FROM dbo.EmployeeMaster e
      LEFT JOIN dbo.enterprise comp ON comp.id = e.CompanyId
      LEFT JOIN dbo.EmployeeMaster mgr ON mgr.EmployeeId = e.ReportingManagerId
      ${ready ? "LEFT JOIN dbo.EmployeeAppointmentLetter l ON l.EmployeeId = e.EmployeeId" : ""}
      WHERE e.IsActive = 1 AND e.JoiningDate IS NOT NULL AND e.JoiningDate <= DATEADD(MONTH, -@M, CAST(SYSDATETIME() AS DATE))
      ORDER BY ${ready ? "CASE WHEN l.LetterId IS NULL THEN 0 ELSE 1 END, " : ""}e.JoiningDate`);
    res.json(r.recordset);
  } catch (e) { console.error("[appointment-letter] eligible:", e.message); res.status(500).json({ error: e.message }); }
});

router.get("/template", requirePageRight(PAGE, "view"), async (req, res) => {
  try {
    const pool = getPool();
    if (!(await hasTables(pool))) return res.json({ Body: DEFAULT_TEMPLATE, Design: null });
    const r = await pool.request().query(`SELECT TOP 1 Body${(await hasDesign(pool)) ? ", Design" : ", NULL AS Design"} FROM dbo.AppointmentLetterTemplate ORDER BY TemplateId`);
    let design = null;
    try { design = r.recordset[0]?.Design ? JSON.parse(r.recordset[0].Design) : null; } catch { design = null; }
    res.json({ Body: r.recordset[0]?.Body || DEFAULT_TEMPLATE, Design: design });
  } catch (e) { console.error("[appointment-letter] template:", e.message); res.status(500).json({ error: e.message }); }
});

router.put("/template", requirePageRight(PAGE, "edit"), async (req, res) => {
  const body = String(req.body?.Body || "");
  if (!body.trim()) return res.status(400).json({ error: "The letter text is required." });
  try {
    if (!(await hasTables(getPool()))) return res.status(503).json({ error: NOT_READY });
    const withDesign = await hasDesign(getPool()) && req.body?.Design && typeof req.body.Design === "object";
    const design = withDesign ? JSON.stringify(req.body.Design).slice(0, 20000) : null;
    await getPool().request().input("B", sql.NVarChar(sql.MAX), body).input("G", sql.NVarChar(sql.MAX), design).input("U", sql.Int, req.user?.userId || null).query(`
      IF EXISTS (SELECT 1 FROM dbo.AppointmentLetterTemplate)
        UPDATE dbo.AppointmentLetterTemplate SET Body = @B${withDesign ? ", Design = @G" : ""}, UpdatedBy = @U, UpdatedAt = SYSUTCDATETIME()
        WHERE TemplateId = (SELECT MIN(TemplateId) FROM dbo.AppointmentLetterTemplate)
      ELSE INSERT INTO dbo.AppointmentLetterTemplate (Body${withDesign ? ", Design" : ""}, UpdatedBy, UpdatedAt) VALUES (@B${withDesign ? ", @G" : ""}, @U, SYSUTCDATETIME())`);
    res.json({ message: "Template saved" });
  } catch (e) { console.error("[appointment-letter] save template:", e.message); res.status(500).json({ error: e.message }); }
});

/** Letterhead of a company (logo + contact lines), for the letter's header. */
// Companies for the design preview's company picker.
router.get("/companies", requirePageRight(PAGE, "view"), async (req, res) => {
  try {
    const r = await getPool().request().query(`
      SELECT id AS CompanyId, name AS CompanyName FROM dbo.enterprise
      WHERE business_type = 'C' AND (discontinue IS NULL OR discontinue = 0) ORDER BY name`);
    res.json(r.recordset);
  } catch (e) { console.error("[appointment-letter] companies:", e.message); res.status(500).json({ error: e.message }); }
});

router.get("/letterhead/:companyId", requirePageRight(PAGE, "view"), async (req, res) => {
  const id = Number.parseInt(req.params.companyId, 10);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "Invalid company" });
  try {
    const c = (await getPool().request().input("I", sql.Int, id).query(`
      SELECT name, logo, address, address_line2, address_line3, city, state, pincode, phone_number, phone, email, website, cin, gst_no
      FROM dbo.enterprise WHERE id = @I`)).recordset[0];
    if (!c) return res.status(404).json({ error: "Company not found" });
    const place = [c.city, c.state].filter(Boolean).join(", ") + (c.pincode ? ` - ${c.pincode}` : "");
    res.json({
      name: c.name, logo: typeof c.logo === "string" && c.logo.startsWith("data:image/") ? c.logo : null,
      address: [c.address, c.address_line2, c.address_line3, place].filter((x) => x && String(x).trim()).join(", "),
      phone: c.phone_number || c.phone || null, email: c.email || null, website: c.website || null, cin: c.cin || null, gst: c.gst_no || null,
    });
  } catch (e) { console.error("[appointment-letter] letterhead:", e.message); res.status(500).json({ error: e.message }); }
});

/** Generate (first time: new number APL/YYYY/0001 and today's date; later: the same number and date for a reprint). */
router.post("/:employeeId/generate", requirePageRight(PAGE, "create"), async (req, res) => {
  const id = Number.parseInt(req.params.employeeId, 10);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "Invalid employee" });
  const pool = getPool();
  try {
    if (!(await hasTables(pool))) return res.status(503).json({ error: NOT_READY });
    const e = (await pool.request().input("E", sql.Int, id).input("M", sql.Int, monthsDone()).query(`
      SELECT EmployeeId FROM dbo.EmployeeMaster WHERE EmployeeId = @E AND IsActive = 1 AND JoiningDate <= DATEADD(MONTH, -@M, CAST(SYSDATETIME() AS DATE))`)).recordset[0];
    if (!e) return res.status(400).json({ error: `Only active employees who have completed ${monthsDone()} months can get an appointment letter.` });
    for (let attempt = 0; attempt < 3; attempt++) {
      const have = (await pool.request().input("E", sql.Int, id).query("SELECT LetterNo, LetterDate FROM dbo.EmployeeAppointmentLetter WHERE EmployeeId = @E")).recordset[0];
      if (have) return res.json({ LetterNo: have.LetterNo, LetterDate: have.LetterDate, isNew: false });
      const year = new Date().getFullYear();
      const n = (await pool.request().input("P", sql.NVarChar(30), `APL/${year}/%`)
        .query("SELECT COUNT(*) AS n FROM dbo.EmployeeAppointmentLetter WHERE LetterNo LIKE @P")).recordset[0].n + 1;
      const no = `APL/${year}/${String(n).padStart(4, "0")}`;
      try {
        const r = await pool.request().input("E", sql.Int, id).input("No", sql.NVarChar(30), no).input("By", sql.NVarChar(200), actorOf(req)).query(`
          INSERT INTO dbo.EmployeeAppointmentLetter (EmployeeId, LetterNo, LetterDate, GeneratedBy)
          OUTPUT INSERTED.LetterNo, INSERTED.LetterDate VALUES (@E, @No, CAST(DATEADD(MINUTE, 330, SYSUTCDATETIME()) AS DATE), @By)`);
        return res.json({ ...r.recordset[0], isNew: true });
      } catch (err) {
        if (!/UQ_EmployeeAppointmentLetter/.test(err.message)) throw err; // two at once: try the next number
      }
    }
    res.status(409).json({ error: "Couldn't assign a letter number — try again." });
  } catch (err) { console.error("[appointment-letter] generate:", err.message); res.status(500).json({ error: err.message }); }
});

/**
 * One employee's generated letter as a print-ready page (Employee Portal / app "My documents"), or null when HR hasn't
 * generated it yet. Uses the saved design, text and the employee's company letterhead.
 */
async function letterFor(pool, employeeId) {
  if (!(await hasTables(pool))) return null;
  const e = (await pool.request().input("E", sql.Int, employeeId).query(`
    SELECT e.EmployeeId, e.CompanyId, e.EmployeeCode, e.EmployeeName, e.Address, e.Designation, e.Department, e.JoiningDate, e.ConfirmationDate,
           e.EmploymentType, e.CTCAmount, e.CTCFrequency, comp.name AS CompanyName, mgr.EmployeeName AS ReportingManager,
           (SELECT STRING_AGG(w.LocationName, ', ') FROM dbo.EmployeeWorkLocation x JOIN dbo.WorkLocationMaster w ON w.LocationId = x.LocationId
             WHERE x.EmployeeId = e.EmployeeId AND (COL_LENGTH('dbo.EmployeeWorkLocation', 'AccessType') IS NULL OR x.AccessType = N'Punch')) AS WorkLocation,
           l.LetterNo, CONVERT(char(10), l.LetterDate, 23) AS LetterDate
    FROM dbo.EmployeeMaster e
    JOIN dbo.EmployeeAppointmentLetter l ON l.EmployeeId = e.EmployeeId
    LEFT JOIN dbo.enterprise comp ON comp.id = e.CompanyId
    LEFT JOIN dbo.EmployeeMaster mgr ON mgr.EmployeeId = e.ReportingManagerId
    WHERE e.EmployeeId = @E`)).recordset[0];
  if (!e) return null;
  const t = (await pool.request().query(`SELECT TOP 1 Body${(await hasDesign(pool)) ? ", Design" : ", NULL AS Design"} FROM dbo.AppointmentLetterTemplate ORDER BY TemplateId`)).recordset[0];
  let design = null;
  try { design = t?.Design ? JSON.parse(t.Design) : null; } catch { design = null; }
  let head = null;
  if (e.CompanyId) {
    const c = (await pool.request().input("I", sql.Int, e.CompanyId).query(`
      SELECT name, logo, address, address_line2, address_line3, city, state, pincode, phone_number, phone, email, website, cin, gst_no
      FROM dbo.enterprise WHERE id = @I`)).recordset[0];
    if (c) {
      const place = [c.city, c.state].filter(Boolean).join(", ") + (c.pincode ? ` - ${c.pincode}` : "");
      head = { name: c.name, logo: typeof c.logo === "string" && c.logo.startsWith("data:image/") ? c.logo : null,
        address: [c.address, c.address_line2, c.address_line3, place].filter((x) => x && String(x).trim()).join(", "),
        phone: c.phone_number || c.phone || null, email: c.email || null, website: c.website || null, cin: c.cin || null, gst: c.gst_no || null };
    }
  }
  const { letterHtml, DEFAULT_DESIGN } = require("../services/appointmentLetterHtml");
  const iso = (d) => (d ? new Date(d).toISOString().slice(0, 10) : null);
  const emp = { ...e, JoiningDate: iso(e.JoiningDate), ConfirmationDate: iso(e.ConfirmationDate) };
  const letter = { LetterNo: e.LetterNo, LetterDate: e.LetterDate };
  return { letterNo: e.LetterNo, letterDate: e.LetterDate, html: letterHtml({ ...DEFAULT_DESIGN, ...(design || {}) }, head, emp, letter, t?.Body || DEFAULT_TEMPLATE) };
}

router.letterFor = letterFor;
module.exports = router;
