// Loans & salary advances (HR and Payroll). Approving uses the same "Payroll Approval" right as a payroll run.
const express = require("express");
const router = express.Router();
router.use(require("../middleware/apiRateLimit"));
const { getPool } = require("../db");
const { requirePageRight, pageRightByMethod } = require("../middleware/requirePageRight");
const loans = require("../services/employeeLoans");

const run = (work) => async (req, res) => {
  const id = req.params.id == null ? null : Number(req.params.id);
  if (id !== null && (!Number.isInteger(id) || id <= 0)) return res.status(400).json({ error: "Invalid id" });
  try {
    if (!(await loans.ready(getPool()))) return res.status(503).json({ error: "Loans aren't set up on the server yet (migration 788)." });
    res.json(await work(getPool(), id, req));
  } catch (e) {
    if (e instanceof loans.LoanError) return res.status(e.status).json({ error: e.message });
    console.error("[employee-loan]", e.message);
    res.status(500).json({ error: "Couldn't complete this. Try again." });
  }
};
const right = pageRightByMethod("employee-loan");
const edit = requirePageRight("employee-loan", "edit");
const approve = requirePageRight("payroll-approval", "edit");

router.get("/", right, run((pool) => loans.list(pool)));
router.get("/:id", right, run((pool, id) => loans.one(pool, id)));
router.post("/", right, run((pool, _id, req) => loans.create(pool, req.body || {}, req.user)));
router.put("/:id", right, run((pool, id, req) => loans.update(pool, id, req.body || {}, req.user)));
router.delete("/:id", right, run((pool, id) => loans.remove(pool, id)));
router.post("/:id/decide", approve, run((pool, id, req) => loans.decide(pool, id, req.body || {}, req.user)));
router.post("/:id/repay", edit, run((pool, id, req) => loans.repay(pool, id, req.body || {}, req.user)));

module.exports = router;
