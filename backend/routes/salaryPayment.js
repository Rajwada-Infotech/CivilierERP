// Salary payments against locked payroll runs (HR and Payroll › Salary Payments).
const express = require("express");
const router = express.Router();
router.use(require("../middleware/apiRateLimit"));
const { getPool } = require("../db");
const { requirePageRight } = require("../middleware/requirePageRight");
const pay = require("../services/salaryPayments");

const run = (work) => async (req, res) => {
  const id = req.params.id == null ? null : Number(req.params.id);
  if (id !== null && (!Number.isInteger(id) || id <= 0)) return res.status(400).json({ error: "Invalid id" });
  try {
    if (!(await pay.ready(getPool()))) return res.status(503).json({ error: "Salary payments aren't set up on the server yet (migration 788)." });
    res.json(await work(getPool(), id, req));
  } catch (e) {
    if (e instanceof pay.PaymentError) return res.status(e.status).json({ error: e.message });
    console.error("[salary-payment]", e.message);
    res.status(500).json({ error: "Couldn't complete this. Try again." });
  }
};
const right = (action) => requirePageRight("salary-payment", action);

router.get("/runs", right("view"), run((pool) => pay.runs(pool)));
router.get("/runs/:id", right("view"), run((pool, id) => pay.detail(pool, id)));
router.get("/runs/:id/bank-sheet", right("export"), run((pool, id) => pay.bankSheet(pool, id)));
router.post("/runs/:id/pay", right("create"), run((pool, id, req) => pay.pay(pool, id, req.body || {}, req.user)));
router.post("/payments/:id/reverse", right("edit"), run((pool, id, req) => pay.reverse(pool, id, req.body || {}, req.user)));

module.exports = router;
