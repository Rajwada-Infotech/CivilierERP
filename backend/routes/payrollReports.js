// Payroll reports: Reports › HR and Payroll, and the payroll figures on the HR dashboard. They show salaries, so they need
// their own right. A report answers { data, total, page, totalPages }, everything on page 1.
const express = require("express");
const router = express.Router();
router.use(require("../middleware/apiRateLimit"));
const { getPool } = require("../db");
const { requirePageRight } = require("../middleware/requirePageRight");
const reports = require("../services/payrollReports");

const run = (work) => async (req, res) => {
  try {
    if (!(await reports.ready(getPool()))) return res.status(503).json({ error: "Payroll reports aren't set up on the server yet (migration 790)." });
    res.json(await work(req));
  } catch (e) {
    if (e instanceof reports.ReportError) return res.status(e.status).json({ error: e.message });
    console.error("[payroll-reports]", e.message);
    res.status(500).json({ error: "Couldn't load the report. Try again." });
  }
};
router.use(requirePageRight("payroll-reports", "view"));
router.get("/summary", run(() => reports.summary(getPool())));
router.get("/:id", run(async (req) => {
  if (Number(req.query.page || 1) > 1) return { data: [], total: 0, page: Number(req.query.page), totalPages: 1 };
  const data = await reports.report(getPool(), req.params.id, req.query);
  return { data, total: data.length, page: 1, totalPages: 1 };
}));

module.exports = router;
