const allowRoles = require("../middleware/role");
const { pageRightByMethod, requirePageRight, requireAnyPageRight } = require("../middleware/requirePageRight");
const express = require("express");
const router = express.Router();
const apiRateLimit = require("../middleware/apiRateLimit");
router.use(apiRateLimit);
const { getPool, sql } = require("../db");
const deductions = require("../services/payrollDeductions");
const employment = require("../services/payrollEmployment");
const hrSettings = require("../services/hrSettings");
const extras = require("../services/payrollExtras");
const loans = require("../services/employeeLoans");
const salary = require("../services/salaryHistory");
const adjust = require("../services/payrollAdjustments");
const approval = require("../services/payrollApproval");
const { bumpCacheVersion } = require("../redis");
// The overtime and incentive lists show which payroll pays each record.
const extrasChanged = () => Promise.all(["overtime-record", "incentive-record"].map((k) => bumpCacheVersion(k).catch(() => {})));

// Salary figures: only people with the Payroll Run right.
const canView = requirePageRight("payroll-run", "view");
const dedEdit = requirePageRight("payroll-run", "edit");

const runSelect = async (pool) => `
  SELECT r.PayrollRunId, r.CompanyId, comp.name AS CompanyName, r.PeriodMonth, r.PeriodYear, r.Status,
         r.ProcessedAt, r.CreatedAt,${(await extras.ready(pool)) ? " r.ApprovedAt, r.ApprovedByName," : ""}${(await adjust.ready(pool)) ? " r.RunType, r.ParentRunId," : ""}
         (SELECT COUNT(*) FROM dbo.PayrollRunEmployee pre WHERE pre.PayrollRunId = r.PayrollRunId) AS EmployeeCount
  FROM dbo.PayrollRun r
  LEFT JOIN dbo.enterprise comp ON comp.id = r.CompanyId
`;

// GET all payroll runs
// (the HR dashboard shows this list too: month, status and head count, no salaries)
router.get("/", requireAnyPageRight(["payroll-run", "hr-payroll-dashboard"], "view"), require("../lib/paging").pageable(), async (req, res) => {
  try {
    const pool = getPool();
    const result = await pool.request().query(`${await runSelect(pool)} ORDER BY r.PeriodYear DESC, r.PeriodMonth DESC`);
    res.json(result.recordset);
  } catch (err) {
    console.error("[payroll-run] GET error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// GET one payroll run + its per-employee summary
router.get("/:id", canView, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isFinite(id) || id <= 0) return res.status(400).json({ error: "Invalid id" });
  try {
    const pool = getPool();
    const runRes = await pool.request().input("Id", sql.Int, id).query(`${await runSelect(pool)} WHERE r.PayrollRunId = @Id`);
    if (!runRes.recordset.length) return res.status(404).json({ error: "Payroll run not found" });

    const employeesRes = await pool.request().input("Id", sql.Int, id).query(`
      SELECT pre.PayrollRunEmployeeId, pre.EmployeeId, e.EmployeeCode, e.EmployeeName,
             pre.SalaryStructureId, ss.Name AS SalaryStructureName,
             pre.CTCUsed, pre.MonthlyCTCUsed, pre.GrossSalary, pre.TotalEmployeeDeduction,
             pre.NetSalary, pre.TotalEmployerContribution, pre.TotalCTC, pre.ComputedAt
             ${(await employment.hasColumns(pool)) ? ", pre.PaidFrom, pre.PaidTo" : ""}${(await adjust.ready(pool)) ? ", pre.IsTopUp" : ""}
             ${(await deductions.ready(pool)) ? `, pre.AttendanceDeduction,
             (SELECT COUNT(*) FROM dbo.PayrollRunDeduction d WHERE d.PayrollRunId = pre.PayrollRunId AND d.EmployeeId = pre.EmployeeId) AS DeductionReasons,
             (SELECT COUNT(*) FROM dbo.PayrollRunDeduction d WHERE d.PayrollRunId = pre.PayrollRunId AND d.EmployeeId = pre.EmployeeId AND d.Selected = 1) AS DeductionsSelected` : ""}
      FROM dbo.PayrollRunEmployee pre
      JOIN dbo.EmployeeMaster e ON e.EmployeeId = pre.EmployeeId
      LEFT JOIN dbo.SalaryStructure ss ON ss.SalaryStructureId = pre.SalaryStructureId
      WHERE pre.PayrollRunId = @Id
      ORDER BY e.EmployeeName
    `);

    const emps = employeesRes.recordset;
    const pgq = require("../lib/paging").pageOf(req.query);
    if (!pgq) return res.json({ ...runRes.recordset[0], Employees: emps });
    // One page of employees (search by name / code), with the run's totals over every employee.
    const sum = (k) => emps.reduce((t, e) => t + (Number(e[k]) || 0), 0);
    const page = require("../lib/paging").sliceRows(emps, pgq, { searchKeys: ["EmployeeName", "EmployeeCode"] });
    res.json({ ...runRes.recordset[0], Employees: page.rows, EmployeeTotal: page.total, EmployeeCount: emps.length, Page: page.page, PageSize: page.pageSize,
      Totals: { gross: sum("GrossSalary"), ded: sum("TotalEmployeeDeduction"), net: sum("NetSalary"), ctc: sum("TotalCTC") } });
  } catch (err) {
    console.error("[payroll-run] GET /:id error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// POST -- create a Draft run for Company + Month + Year
router.post("/", pageRightByMethod("payroll-run"), async (req, res) => {
  const { CompanyId, PeriodMonth, PeriodYear } = req.body;
  const month = Number(PeriodMonth);
  const year = Number(PeriodYear);
  if (!Number.isFinite(month) || month < 1 || month > 12) return res.status(400).json({ error: "PeriodMonth must be 1-12" });
  if (!Number.isFinite(year) || year < 2000) return res.status(400).json({ error: "PeriodYear is required" });
  try {
    const pool = getPool();
    const createdBy = req.user?.userId || null;
    const result = await pool
      .request()
      .input("CompanyId", sql.Int, CompanyId || null)
      .input("PeriodMonth", sql.Int, month)
      .input("PeriodYear", sql.Int, year)
      .input("CreatedBy", sql.Int, createdBy)
      .query(`
        INSERT INTO dbo.PayrollRun (CompanyId, PeriodMonth, PeriodYear, Status, CreatedBy, CreatedAt)
        OUTPUT INSERTED.PayrollRunId
        VALUES (@CompanyId, @PeriodMonth, @PeriodYear, N'Draft', @CreatedBy, SYSUTCDATETIME())
      `);
    res.json({ message: "Payroll run created", id: result.recordset[0].PayrollRunId });
  } catch (err) {
    if (err.number === 2627 || err.number === 2601) {
      return res.status(409).json({ error: "A payroll run for this company/period already exists" });
    }
    console.error("[payroll-run] POST error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// POST /:id/process -- computes (or recomputes) every eligible employee's
// salary for this run's period, using the Salary Structure version whose
// Effective From/To window covers the period's last day. Idempotent while
// the run is Draft/Processed; rejected once Locked (spec 15).
router.post("/:id/process", pageRightByMethod("payroll-run"), async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isFinite(id) || id <= 0) return res.status(400).json({ error: "Invalid id" });
  const pool = getPool();
  try {
    const withDeductions = await deductions.ready(pool);
    const runRes = await pool.request().input("Id", sql.Int, id)
      .query(`SELECT PayrollRunId, CompanyId, PeriodMonth, PeriodYear, Status${withDeductions ? ", PerDayBasis, WorkHoursPerDay" : ""} FROM dbo.PayrollRun WHERE PayrollRunId = @Id`);
    const run = runRes.recordset[0];
    if (!run) return res.status(404).json({ error: "Payroll run not found" });
    if (run.Status === "Locked") return res.status(400).json({ error: "This payroll run is locked and cannot be reprocessed" });
    if (run.Status === "Approved") return res.status(400).json({ error: "This payroll run is approved. Send it back first to process it again." });

    // Manual adjustments; and a supplementary run pays a salary only to the missed employees HR added to it.
    const withTopUp = await adjust.ready(pool);
    const kind = withTopUp ? (await pool.request().input("Id", sql.Int, id).query("SELECT RunType, ParentRunId FROM dbo.PayrollRun WHERE PayrollRunId = @Id")).recordset[0] : null;
    const supplementary = kind?.RunType === "Supplementary";
    const added = await adjust.list(pool, id);
    const addedOf = (employeeId) => added.filter((a) => a.EmployeeId === employeeId);
    const missed = new Set(added.filter((a) => a.Kind === "Salary").map((a) => a.EmployeeId));
    const employees = (await employment.candidates(pool, run)).filter((e) => !supplementary || missed.has(e.EmployeeId));
    const withDates = await employment.hasColumns(pool);
    const withPlace = await require("../services/payrollReports").ready(pool);
    await hrSettings.refresh(pool);
    const blockOverCtc = !!hrSettings.get("blockCtcMismatch");

    const revs = await salary.revisions(pool);
    const findStructure = salary.structures(pool);
    let results = [];
    const skipped = [];
    const warnings = [];

    for (const emp of employees) {
      const work = employment.employment(run, emp);
      if (!work.include) {
        skipped.push({ EmployeeId: emp.EmployeeId, EmployeeName: emp.EmployeeName, reason: work.reason });
        continue;
      }
      const pay = await salary.forMonth(findStructure, emp, revs.get(emp.EmployeeId), run, work);
      if (pay.error) {
        skipped.push({ EmployeeId: emp.EmployeeId, EmployeeName: emp.EmployeeName, reason: pay.error });
        continue;
      }
      const { calc, engineLines, structure } = pay;
      const over = pay.mismatches.find((m) => m.over);
      if (over && blockOverCtc) {
        skipped.push({ EmployeeId: emp.EmployeeId, EmployeeName: emp.EmployeeName, reason: `${over.message} Correct the CTC or the structure, then process again.` });
        continue;
      }
      for (const m of pay.mismatches) warnings.push({ EmployeeId: emp.EmployeeId, EmployeeName: emp.EmployeeName, reason: m.message });
      if (pay.changes.length) warnings.push({ EmployeeId: emp.EmployeeId, EmployeeName: emp.EmployeeName, reason: `Salary changed on ${pay.changes.map(salary.show).join(" and ")}, so each part of the month is paid at its own rate.` });
      // Attendance & leave deduction reasons for this employee (nothing is deducted until HR selects them).
      const found = withDeductions ? (await deductions.detect(pool, run, emp.EmployeeId, calc.totals.FullMonthGross, work)).items : null;
      results.push({ emp, structure, calc, engineLines, found, work, ctc: pay.ctc });
    }

    const tx = pool.transaction();
    await tx.begin();
    try {
      // One payroll of a month at a time, so two runs can't take the same employee; and a run locked meanwhile stays as it is.
      const lock = (await tx.request().input("K", sql.NVarChar(60), `payroll-${run.PeriodYear}-${run.PeriodMonth}`)
        .query("DECLARE @r INT; EXEC @r = sp_getapplock @Resource = @K, @LockMode = 'Exclusive', @LockOwner = 'Transaction', @LockTimeout = 30000; SELECT @r AS r")).recordset[0].r;
      const nowStatus = (await tx.request().input("Id", sql.Int, id)
        .query("SELECT Status FROM dbo.PayrollRun WITH (UPDLOCK, HOLDLOCK) WHERE PayrollRunId = @Id")).recordset[0]?.Status;
      const stop = lock < 0 ? "Another payroll run of this month is being processed. Try again in a minute."
        : !nowStatus ? "This payroll run was deleted."
        : nowStatus === "Locked" || nowStatus === "Approved" ? `This payroll run is ${nowStatus.toLowerCase()} and cannot be reprocessed` : null;
      if (stop) {
        await tx.rollback();
        return res.status(409).json({ error: stop });
      }

      // An employee is paid by one run a month (an all-companies run and a company run can both reach the same person).
      const elsewhere = new Map((await tx.request().input("Id", sql.Int, id).input("M", sql.Int, run.PeriodMonth).input("Y", sql.Int, run.PeriodYear).query(`
        SELECT pre.EmployeeId, r.Status, comp.name AS CompanyName
        FROM dbo.PayrollRunEmployee pre JOIN dbo.PayrollRun r ON r.PayrollRunId = pre.PayrollRunId
        LEFT JOIN dbo.enterprise comp ON comp.id = r.CompanyId
        WHERE r.PeriodMonth = @M AND r.PeriodYear = @Y AND r.PayrollRunId <> @Id${withTopUp ? " AND pre.IsTopUp = 0" : ""}`)).recordset.map((x) => [x.EmployeeId, x]));
      for (const { emp } of results) {
        const o = elsewhere.get(emp.EmployeeId);
        if (o) skipped.push({ EmployeeId: emp.EmployeeId, EmployeeName: emp.EmployeeName, reason: `Already in this month's ${o.CompanyName || "All Companies"} run (${o.Status})` });
      }
      results = results.filter((x) => !elsewhere.has(x.emp.EmployeeId));

      // Supplementary: late overtime and incentives, and HR's adjustments, for people the locked run already paid.
      if (supplementary) {
        const paid = await adjust.paidInMonth(tx, run);
        const late = await extras.forRun(tx, run);
        for (const employeeId of new Set([...late.keys(), ...added.map((a) => a.EmployeeId)])) {
          const base = paid.get(employeeId);
          if (base?.PayrollRunId === kind.ParentRunId) results.push(adjust.topUp(base));
        }
      }
      const here = new Set(results.map((x) => x.emp.EmployeeId));
      for (const a of added) if (!here.has(a.EmployeeId) && !skipped.some((x) => x.EmployeeId === a.EmployeeId)) skipped.push({ EmployeeId: a.EmployeeId, EmployeeName: a.EmployeeName, reason: `Has an adjustment (${a.Title}) but isn't paid in this run` });

      // Employees computed earlier who no longer belong in the run leave it, instead of keeping their old figures.
      const keep = JSON.stringify(results.map((x) => x.emp.EmployeeId));
      await tx.request().input("RunId", sql.Int, id).input("Keep", sql.NVarChar(sql.MAX), keep).query(`
        DELETE prl FROM dbo.PayrollRunEmployeeLines prl
        JOIN dbo.PayrollRunEmployee pre ON pre.PayrollRunEmployeeId = prl.PayrollRunEmployeeId
        WHERE pre.PayrollRunId = @RunId AND pre.EmployeeId NOT IN (SELECT CAST(value AS INT) FROM OPENJSON(@Keep));
        DELETE FROM dbo.PayrollRunEmployee
        WHERE PayrollRunId = @RunId AND EmployeeId NOT IN (SELECT CAST(value AS INT) FROM OPENJSON(@Keep));`);

      // Approved overtime and incentives of the month, each paid by one run only.
      const withExtras = await extras.ready(tx);
      if (withExtras) await tx.request().input("RunId", sql.Int, id).query("DELETE FROM dbo.PayrollRunExtra WHERE PayrollRunId = @RunId");
      const paidExtras = [];
      const withLoans = await loans.ready(tx);
      if (withLoans) await tx.request().input("RunId", sql.Int, id).query("DELETE FROM dbo.EmployeeLoanRecovery WHERE PayrollRunId = @RunId");
      const withArrears = await salary.ready(tx);
      if (withArrears) await tx.request().input("RunId", sql.Int, id).query("DELETE FROM dbo.PayrollRunArrear WHERE PayrollRunId = @RunId");
      const findInTx = salary.structures(tx);
      const loansOf = await loans.forRun(tx, run); // this month's loan and advance installments
      const extraOf = withExtras ? await extras.forRun(tx, run) : new Map();

      for (const { emp, structure, calc, engineLines, work, ctc, topUp } of results) {
        const rates = deductions.rates(run, calc.totals.FullMonthGross);
        const extra = (extraOf.get(emp.EmployeeId) || []).map((x) => extras.price(run, rates, x));
        const extraPay = extras.total(extra);
        const recover = topUp ? [] : loansOf.get(emp.EmployeeId) || [];
        const loanCut = loans.total(recover);
        const back = withArrears && !topUp ? await salary.arrears(tx, findInTx, emp, revs.get(emp.EmployeeId), run) : []; // earlier locked months after a late raise
        const sumOf = (list) => list.reduce((t, a) => t + a.amount, 0);
        const byHand = adjust.lines(addedOf(emp.EmployeeId));
        const handPay = byHand.filter((l) => l.type === "Earning").reduce((t, l) => t + l.Amount, 0), handCut = byHand.filter((l) => l.type === "Deduction").reduce((t, l) => t + l.Amount, 0);
        const backPay = sumOf(back.filter((a) => a.amount > 0)), backCut = -sumOf(back.filter((a) => a.amount < 0));
        await tx.request().input("RunId", sql.Int, id).input("EmployeeId", sql.Int, emp.EmployeeId)
          .query(`
            DELETE prl FROM dbo.PayrollRunEmployeeLines prl
            JOIN dbo.PayrollRunEmployee pre ON pre.PayrollRunEmployeeId = prl.PayrollRunEmployeeId
            WHERE pre.PayrollRunId = @RunId AND pre.EmployeeId = @EmployeeId
          `);
        await tx.request().input("RunId", sql.Int, id).input("EmployeeId", sql.Int, emp.EmployeeId)
          .query("DELETE FROM dbo.PayrollRunEmployee WHERE PayrollRunId = @RunId AND EmployeeId = @EmployeeId");

        const preRes = await tx
          .request()
          .input("RunId", sql.Int, id)
          .input("EmployeeId", sql.Int, emp.EmployeeId)
          .input("StructureId", sql.Int, structure.SalaryStructureId)
          .input("CTCUsed", sql.Decimal(18, 2), ctc)
          .input("MonthlyCTCUsed", sql.Decimal(18, 2), calc.totals.MonthlyCTC)
          .input("GrossSalary", sql.Decimal(18, 2), calc.totals.GrossSalary + extraPay + backPay + handPay)
          .input("TotalEmployeeDeduction", sql.Decimal(18, 2), calc.totals.TotalEmployeeDeduction + loanCut + backCut + handCut)
          .input("NetSalary", sql.Decimal(18, 2), calc.totals.NetSalary + extraPay + backPay + handPay - loanCut - backCut - handCut)
          .input("TotalEmployerContribution", sql.Decimal(18, 2), calc.totals.TotalEmployerContribution)
          .input("TotalCTC", sql.Decimal(18, 2), calc.totals.TotalCTC)
          .input("FullMonthGross", sql.Decimal(18, 2), calc.totals.FullMonthGross)
          .input("PaidFrom", sql.Date, work.from)
          .input("PaidTo", sql.Date, work.to)
          .input("TopUp", sql.Bit, topUp ? 1 : 0)
          .query(`
            INSERT INTO dbo.PayrollRunEmployee (
              PayrollRunId, EmployeeId, SalaryStructureId, CTCUsed, MonthlyCTCUsed, GrossSalary,
              TotalEmployeeDeduction, NetSalary, TotalEmployerContribution, TotalCTC, ComputedAt${withDeductions ? ", StructureNetSalary, StructureDeduction" : ""}${withDates ? ", FullMonthGross, PaidFrom, PaidTo" : ""}${withTopUp ? ", IsTopUp" : ""}
            )
            OUTPUT INSERTED.PayrollRunEmployeeId
            VALUES (@RunId, @EmployeeId, @StructureId, @CTCUsed, @MonthlyCTCUsed, @GrossSalary,
              @TotalEmployeeDeduction, @NetSalary, @TotalEmployerContribution, @TotalCTC, SYSUTCDATETIME()${withDeductions ? ", @NetSalary, @TotalEmployeeDeduction" : ""}${withDates ? ", @FullMonthGross, @PaidFrom, @PaidTo" : ""}${withTopUp ? ", @TopUp" : ""})
          `);
        const preId = preRes.recordset[0].PayrollRunEmployeeId;
        // Where the employee works now is kept with the payroll, so a later transfer doesn't change old reports.
        if (withPlace) await tx.request().input("P", sql.Int, preId).input("C", sql.Int, run.CompanyId || null).query(`
          UPDATE pre SET CompanyId = COALESCE(@C, e.CompanyId), Department = LEFT(e.Department, 150), Designation = LEFT(e.Designation, 150)
          FROM dbo.PayrollRunEmployee pre JOIN dbo.EmployeeMaster e ON e.EmployeeId = pre.EmployeeId WHERE pre.PayrollRunEmployeeId = @P`);
        if (extra.length || recover.length || back.length || byHand.length) paidExtras.push({ emp, preId, extra, recover, back, byHand });

        for (const line of calc.lines) {
          const engineLine = engineLines.find((l) => l.DeductionAdditionId === line.DeductionAdditionId);
          await tx
            .request()
            .input("PREId", sql.Int, preId)
            .input("HeadId", sql.Int, line.DeductionAdditionId)
            .input("HeadName", sql.NVarChar(150), line.HeadName)
            .input("HeadCode", sql.NVarChar(30), line.HeadCode)
            .input("ComponentType", sql.NVarChar(30), line.HeadType)
            .input("Amount", sql.Decimal(18, 2), line.Amount)
            .input("IncludeInGross", sql.Bit, engineLine?.IncludeInGross ? 1 : 0)
            .input("IncludeInCTC", sql.Bit, engineLine?.IncludeInCTC ? 1 : 0)
            .input("IncludeInNet", sql.Bit, engineLine?.IncludeInNet ? 1 : 0)
            .input("Taxable", sql.Bit, engineLine?.Taxable ? 1 : 0)
            .query(`
              INSERT INTO dbo.PayrollRunEmployeeLines (
                PayrollRunEmployeeId, DeductionAdditionId, HeadName, HeadCode, ComponentType, Amount,
                IncludeInGross, IncludeInCTC, IncludeInNet, Taxable
              )
              VALUES (@PREId, @HeadId, @HeadName, @HeadCode, @ComponentType, @Amount,
                @IncludeInGross, @IncludeInCTC, @IncludeInNet, @Taxable)
            `);
        }
      }

      for (const { emp, preId, extra, recover, back, byHand } of paidExtras) {
        await extras.store(tx, id, emp.EmployeeId, extra);
        await loans.store(tx, run, recover, req.user);
        await salary.storeArrears(tx, id, emp.EmployeeId, back);
        const more = [...extras.lines(extra).map((l) => ({ ...l, type: "Earning" })), ...recover.map((x) => ({ ...loans.lineOf(x), type: "Deduction" })), ...back.map(salary.arrearLine), ...byHand];
        for (const l of more) {
          await tx.request().input("P", sql.Int, preId).input("N", sql.NVarChar(150), l.HeadName).input("C", sql.NVarChar(30), l.HeadCode).input("A", sql.Decimal(18, 2), l.Amount).input("Ty", sql.NVarChar(30), l.type).input("Earn", sql.Bit, l.type === "Earning" ? 1 : 0)
            .query(`INSERT INTO dbo.PayrollRunEmployeeLines (PayrollRunEmployeeId, DeductionAdditionId, HeadName, HeadCode, ComponentType, Amount, IncludeInGross, IncludeInCTC, IncludeInNet, Taxable)
                    VALUES (@P, NULL, @N, @C, @Ty, @A, @Earn, 0, 1, @Earn)`);
        }
      }

      // Keep HR's earlier deduction choices; refresh what was found and re-apply the selected ones to net pay.
      if (withDeductions) for (const { emp, found } of results) await deductions.sync(tx, id, emp.EmployeeId, found, req.user);

      const processedBy = req.user?.userId || null;
      await tx.request().input("Id", sql.Int, id).input("ProcessedBy", sql.Int, processedBy)
        .query("UPDATE dbo.PayrollRun SET Status = N'Processed', ProcessedAt = SYSUTCDATETIME(), ProcessedBy = @ProcessedBy WHERE PayrollRunId = @Id");
      await approval.log(tx, id, "Processed", req.user, `${results.length} employee(s)`);

      await tx.commit();
    } catch (txErr) {
      await tx.rollback();
      throw txErr;
    }

    await extrasChanged();
    res.json({
      message: `Processed ${results.length} employee(s)${skipped.length ? `, ${skipped.length} skipped` : ""}`,
      processed: results.length,
      skipped,
      warnings,
    });
  } catch (err) {
    console.error("[payroll-run] POST /process error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// Processed → Approved (or sent back) → Locked. Approving needs Edit on "Payroll Approval" in Role Rights.
const canApprove = requirePageRight("payroll-approval", "edit");
const step = (fn, where) => async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isFinite(id) || id <= 0) return res.status(400).json({ error: "Invalid id" });
  try { res.json(await fn(getPool(), id, req)); } catch (e) { dedFail(res, e, where); }
};
router.post("/:id/supplementary", pageRightByMethod("payroll-run"), step((pool, id, req) => adjust.createSupplementary(pool, id, req.user), "POST supplementary"));
router.get("/:id/adjustments", canView, step((pool, id) => adjust.view(pool, id), "GET adjustments"));
router.post("/:id/adjustments", dedEdit, step((pool, id, req) => adjust.add(pool, id, req.body || {}, req.user), "POST adjustments"));
router.delete("/:id/adjustments/:adjustmentId", dedEdit, step((pool, id, req) => adjust.remove(pool, id, Number(req.params.adjustmentId), req.user), "DELETE adjustment"));
router.get("/:id/checks", canView, step(async (pool, id) => ({ ...(await approval.checks(pool, id)), history: await approval.history(pool, id) }), "GET checks"));
router.post("/:id/approve", canView, canApprove, step((pool, id, req) => approval.approve(pool, id, req.body, req.user), "POST approve"));
router.post("/:id/send-back", canView, canApprove, step((pool, id, req) => approval.sendBack(pool, id, req.body, req.user), "POST send-back"));
// Final: the frozen payslips go to the employees and nothing in the run can change any more.
router.post("/:id/lock", pageRightByMethod("payroll-run"), step(async (pool, id, req) => { const r = await approval.lock(pool, id, req.user); await extrasChanged(); return r; }, "POST lock"));

// ── Attendance & leave deductions (employee-wise, chosen by HR) ─────────────
// Every change to deductions is an edit of the payroll run (whatever the HTTP verb).
function dedFail(res, err, where) {
  if (err instanceof deductions.DeductionError) return res.status(err.status).json({ error: err.message });
  console.error(`[payroll-run] ${where}:`, err.message);
  return res.status(500).json({ error: err.message });
}
const ids = (req) => ({ runId: parseInt(req.params.id, 10), employeeId: parseInt(req.params.employeeId, 10), deductionId: parseInt(req.params.deductionId, 10) });
// The "Attendance deduction" button: every detected reason of the chosen kinds, for the whole run.
router.get("/:id/attendance-deductions", canView, async (req, res) => {
  try { res.json(await deductions.runSummary(getPool(), ids(req).runId)); } catch (e) { dedFail(res, e, "GET attendance-deductions"); }
});
router.post("/:id/attendance-deductions", dedEdit, async (req, res) => {
  try { res.json(await deductions.applyToRun(getPool(), ids(req).runId, req.body || {}, req.user)); } catch (e) { dedFail(res, e, "POST attendance-deductions"); }
});
router.get("/:id/employee/:employeeId/deductions", canView, async (req, res) => {
  const { runId, employeeId } = ids(req);
  try { res.json(await deductions.view(getPool(), runId, employeeId)); } catch (e) { dedFail(res, e, "GET deductions"); }
});
router.post("/:id/employee/:employeeId/deductions/refresh", dedEdit, async (req, res) => {
  const { runId, employeeId } = ids(req);
  try { res.json(await deductions.refresh(getPool(), runId, employeeId, req.user)); } catch (e) { dedFail(res, e, "POST deductions/refresh"); }
});
router.patch("/:id/deductions/:deductionId", dedEdit, async (req, res) => {
  const { runId, deductionId } = ids(req);
  try { res.json(await deductions.update(getPool(), runId, deductionId, req.body || {}, req.user)); } catch (e) { dedFail(res, e, "PATCH deduction"); }
});
router.post("/:id/employee/:employeeId/deductions/other", dedEdit, async (req, res) => {
  const { runId, employeeId } = ids(req);
  try { res.json(await deductions.addOther(getPool(), runId, employeeId, req.body || {}, req.user)); } catch (e) { dedFail(res, e, "POST deductions/other"); }
});
router.delete("/:id/deductions/:deductionId", dedEdit, async (req, res) => {
  const { runId, deductionId } = ids(req);
  try { res.json(await deductions.removeOther(getPool(), runId, deductionId, req.body || {}, req.user)); } catch (e) { dedFail(res, e, "DELETE deduction"); }
});
router.put("/:id/deduction-settings", dedEdit, async (req, res) => {
  try { res.json(await deductions.setBasis(getPool(), parseInt(req.params.id, 10), req.body || {}, req.user)); } catch (e) { dedFail(res, e, "PUT deduction-settings"); }
});
router.get("/:id/employee/:employeeId/deductions/audit", canView, async (req, res) => {
  const { runId, employeeId } = ids(req);
  try { res.json(await deductions.history(getPool(), runId, employeeId)); } catch (e) { dedFail(res, e, "GET deductions/audit"); }
});

// GET the frozen payslip for one employee in this run, shaped into
// Earnings / Deductions / Net / Employer Contribution / CTC sections
// (spec 13) -- reads only PayrollRunEmployeeLines, never live data, so it
// stays correct even after the Salary Structure later changes (spec 15).
router.get("/:id/employee/:employeeId/payslip", canView, async (req, res) => {
  const runId = parseInt(req.params.id, 10);
  const employeeId = parseInt(req.params.employeeId, 10);
  if (!Number.isFinite(runId) || !Number.isFinite(employeeId)) return res.status(400).json({ error: "Invalid id" });
  try {
    const pool = getPool();
    const runRes = await pool.request().input("RunId", sql.Int, runId).query(`${await runSelect(pool)} WHERE r.PayrollRunId = @RunId`);
    if (!runRes.recordset.length) return res.status(404).json({ error: "Payroll run not found" });

    const preRes = await pool.request().input("RunId", sql.Int, runId).input("EmployeeId", sql.Int, employeeId).query(`
      SELECT pre.PayrollRunEmployeeId, pre.EmployeeId, e.EmployeeCode, e.EmployeeName, e.Designation, e.Department,
             pre.SalaryStructureId, ss.Name AS SalaryStructureName,
             pre.CTCUsed, pre.MonthlyCTCUsed, pre.GrossSalary, pre.TotalEmployeeDeduction,
             pre.NetSalary, pre.TotalEmployerContribution, pre.TotalCTC, pre.ComputedAt
             ${(await employment.hasColumns(pool)) ? ", pre.PaidFrom, pre.PaidTo" : ""}${(await adjust.ready(pool)) ? ", pre.IsTopUp" : ""}
      FROM dbo.PayrollRunEmployee pre
      JOIN dbo.EmployeeMaster e ON e.EmployeeId = pre.EmployeeId
      LEFT JOIN dbo.SalaryStructure ss ON ss.SalaryStructureId = pre.SalaryStructureId
      WHERE pre.PayrollRunId = @RunId AND pre.EmployeeId = @EmployeeId
    `);
    const pre = preRes.recordset[0];
    if (!pre) return res.status(404).json({ error: "No payslip found for this employee in this run" });

    const linesRes = await pool.request().input("PREId", sql.Int, pre.PayrollRunEmployeeId).query(`
      SELECT HeadName, HeadCode, ComponentType, Amount, IncludeInGross, IncludeInCTC, IncludeInNet, Taxable
      FROM dbo.PayrollRunEmployeeLines WHERE PayrollRunEmployeeId = @PREId ORDER BY LineId
    `);
    const lines = linesRes.recordset;
    const attendanceDeductions = await deductions.payslipLines(pool, runId, employeeId);

    res.json({
      Run: runRes.recordset[0],
      Employee: { EmployeeId: pre.EmployeeId, EmployeeCode: pre.EmployeeCode, EmployeeName: pre.EmployeeName, Designation: pre.Designation, Department: pre.Department },
      SalaryStructureName: pre.SalaryStructureName,
      IsTopUp: !!pre.IsTopUp,
      PaidFrom: pre.PaidFrom ?? null,
      PaidTo: pre.PaidTo ?? null,
      CTCUsed: pre.CTCUsed,
      MonthlyCTCUsed: pre.MonthlyCTCUsed,
      Earnings: lines.filter((l) => l.ComponentType === "Earning"),
      // Attendance & leave deductions HR selected are payslip deduction lines too, so the lines add up to the total.
      Deductions: [...lines.filter((l) => l.ComponentType === "Deduction"),
        ...attendanceDeductions.map((d) => ({ HeadName: d.HeadName, HeadCode: d.Category, ComponentType: "Deduction", Amount: Number(d.Amount), IncludeInGross: false, IncludeInCTC: false, IncludeInNet: true, Taxable: false }))],
      AttendanceDeductions: attendanceDeductions,
      EmployerContributions: lines.filter((l) => l.ComponentType === "Employer Contribution"),
      Informational: lines.filter((l) => l.ComponentType === "Informational"),
      GrossSalary: pre.GrossSalary,
      TotalEmployeeDeduction: pre.TotalEmployeeDeduction,
      NetSalary: pre.NetSalary,
      TotalEmployerContribution: pre.TotalEmployerContribution,
      TotalCTC: pre.TotalCTC,
    });
  } catch (err) {
    console.error("[payroll-run] GET /payslip error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// DELETE -- removes the whole run (and its per-employee snapshot + lines,
// cascading via the FK) while it is Draft or Processed. A Locked run holds
// final payslips, so it can't be deleted.
router.delete("/:id", pageRightByMethod("payroll-run"), async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isFinite(id) || id <= 0) return res.status(400).json({ error: "Invalid id" });
  try {
    const pool = getPool();
    const existing = await pool.request().input("Id", sql.Int, id)
      .query("SELECT PeriodMonth, PeriodYear, Status FROM dbo.PayrollRun WHERE PayrollRunId = @Id");
    if (!existing.recordset.length) return res.status(404).json({ error: "Payroll run not found" });

    const LOCKED = "This payroll run is locked. Its payslips are final, so it can't be deleted.";
    if (existing.recordset[0].Status === "Locked") return res.status(400).json({ error: LOCKED });
    if (existing.recordset[0].Status === "Approved") return res.status(400).json({ error: "This payroll run is approved. Send it back first to delete it." });

    const gone = await pool.request().input("Id", sql.Int, id).query("DELETE FROM dbo.PayrollRun WHERE PayrollRunId = @Id AND Status NOT IN (N'Approved', N'Locked')");
    if (!gone.rowsAffected[0]) return res.status(409).json({ error: "This payroll run has just changed — refresh and try again." });
    const { PeriodMonth, PeriodYear } = existing.recordset[0];
    await approval.log(pool, id, "Deleted", req.user, `${PeriodMonth}/${PeriodYear}`);
    await extrasChanged();
    res.json({ message: `Payroll run for ${PeriodMonth}/${PeriodYear} deleted successfully` });
  } catch (err) {
    console.error("[payroll-run] DELETE error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
