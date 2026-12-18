/**
 * HR → Employee Requests (migration 772): profile changes, expense claims and resignations sent from the Employee Portal.
 * View = see them; Edit = decide. See services/employeeSelfService.js.
 */
const express = require("express");
const router = express.Router();
const apiRateLimit = require("../middleware/apiRateLimit");
const { requirePageRight } = require("../middleware/requirePageRight");
const { getPool } = require("../db");
const svc = require("../services/employeeSelfService");
router.use(apiRateLimit);

const PAGE = "employee-requests";
const fail = (res, e, where) => {
  if (!e.status) console.error(`[employee-requests] ${where}:`, e.message);
  res.status(e.status || 500).json({ error: e.message });
};

router.get("/", requirePageRight(PAGE, "view"), require("../lib/paging").pageable({ arrays: ["profile", "claims", "resignations"] }), async (req, res) => {
  try { res.json(await svc.hrList(getPool(), String(req.query.status || "Pending"))); } catch (e) { fail(res, e, "list"); }
});
router.get("/image/:kind/:id", requirePageRight(PAGE, "view"), async (req, res) => {
  try { res.json({ image: await svc.hrImage(getPool(), req.params.kind, req.params.id) }); } catch (e) { fail(res, e, "image"); }
});
router.patch("/profile/:id", requirePageRight(PAGE, "edit"), async (req, res) => {
  try { res.json(await svc.decideProfile(getPool(), req.user, req.params.id, !!req.body?.approve, req.body?.note)); } catch (e) { fail(res, e, "profile"); }
});
router.patch("/claims/:id", requirePageRight(PAGE, "edit"), async (req, res) => {
  try { res.json(await svc.decideClaim(getPool(), req.user, req.params.id, String(req.body?.action || ""), req.body || {})); } catch (e) { fail(res, e, "claim"); }
});
router.patch("/resignations/:id", requirePageRight(PAGE, "edit"), async (req, res) => {
  try { res.json(await svc.decideResignation(getPool(), req.user, req.params.id, !!req.body?.accept, req.body || {})); } catch (e) { fail(res, e, "resignation"); }
});

module.exports = router;
