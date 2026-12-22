/** HR Policy Settings (migration 774): read / save the HR rules Super Admin can change. See services/hrSettings.js. */
const express = require("express");
const router = express.Router();
const apiRateLimit = require("../middleware/apiRateLimit");
const { requirePageRight } = require("../middleware/requirePageRight");
const { getPool } = require("../db");
const settings = require("../services/hrSettings");
router.use(apiRateLimit);

router.get("/", requirePageRight("hr-policy-settings", "view"), async (req, res) => {
  try { res.json(await settings.list(getPool())); } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});
router.put("/", requirePageRight("hr-policy-settings", "edit"), async (req, res) => {
  try { res.json(await settings.save(getPool(), req.body?.values || {}, req.user?.email || req.user?.name)); }
  catch (e) { if (!e.status) console.error("[hr-policy-settings] save:", e.message); res.status(e.status || 500).json({ error: e.message }); }
});

module.exports = router;
