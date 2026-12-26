// Salary revisions (HR and Payroll). Approving uses the same "Payroll Approval" right as a payroll run.
const express = require("express");
const router = express.Router();
router.use(require("../middleware/apiRateLimit"));
const { getPool } = require("../db");
const { requirePageRight } = require("../middleware/requirePageRight");
const history = require("../services/salaryHistory");
const rev = require("../services/salaryRevisions");

const run = (work) => async (req, res) => {
  const id = req.params.id == null ? null : Number(req.params.id);
  if (id !== null && (!Number.isInteger(id) || id <= 0)) return res.status(400).json({ error: "Invalid id" });
  try {
    if (!(await history.ready(getPool()))) return res.status(503).json({ error: "Salary revisions aren't set up on the server yet (migration 789)." });
    res.json(await work(getPool(), id, req));
  } catch (e) {
    if (e instanceof rev.RevisionError) return res.status(e.status).json({ error: e.message });
    console.error("[salary-revision]", e.message);
    res.status(500).json({ error: "Couldn't complete this. Try again." });
  }
};
const right = (action) => requirePageRight("salary-revision", action);

router.get("/", right("view"), run((pool) => rev.list(pool)));
router.get("/options", right("create"), run(async (pool) => ({ employees: await rev.employees(pool), structures: await rev.structureCodes(pool) })));
router.post("/preview", right("view"), run(async (pool, _id, req) => rev.preview(pool, req.body || {})));
router.post("/", right("create"), run((pool, _id, req) => rev.create(pool, req.body || {}, req.user)));
router.post("/:id/decide", requirePageRight("payroll-approval", "edit"), run((pool, id, req) => rev.decide(pool, id, req.body || {}, req.user)));
router.post("/:id/cancel", right("edit"), run((pool, id, req) => rev.cancel(pool, id, req.body || {}, req.user)));

module.exports = router;
