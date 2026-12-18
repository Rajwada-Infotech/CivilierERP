/** Admin → App Error Log: errors reported by the Employee Portal App (migration 775). */
const express = require("express");
const router = express.Router();
const apiRateLimit = require("../middleware/apiRateLimit");
const { requirePageRight } = require("../middleware/requirePageRight");
const { getPool } = require("../db");
router.use(apiRateLimit);
router.get("/", requirePageRight("app-error-log", "view"), require("../lib/paging").pageable({ arrays: ["rows"] }), async (req, res) => {
  try { res.json(await require("../services/clientErrors").list(getPool(), req.query.days)); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
module.exports = router;
