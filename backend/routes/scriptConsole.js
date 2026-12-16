"use strict";

/**
 * Script Console (Admin > Script Console): run Node scripts on the server, like `docker compose exec backend node -`,
 * from the browser. Super admin only:
 *
 *   1. the role is checked here on every route (not only by the page); no other role gets in, whatever its rights,
 *   2. scripts, variables and output are encrypted at rest with a key the server derives (services/scriptVault.js),
 *   3. every run is written to dbo.ScriptRunLog before it starts - no run without a record.
 *
 * Until 2026-12-15 a super admin also had to enter a 256-bit vault key; that step was removed (migration 760).
 */

const express = require("express");
const rateLimit = require("../middleware/rateLimiter");
const apiRateLimit = require("../middleware/apiRateLimit");
const { isSuperAdmin } = require("../middleware/maintenanceGate");
const vault = require("../services/scriptVault");
const runner = require("../services/scriptRunner");
const store = require("../services/scriptConsoleStore");

const router = express.Router();
router.use(apiRateLimit);
router.use(rateLimit({ windowMs: 15 * 60 * 1000, max: 3000, validate: false, message: { error: "Too many requests, please try again later." } }));

// 1. Super admin only, on every route.
router.use((req, res, next) => {
  if (!isSuperAdmin(req.user?.role)) return res.status(403).json({ error: "Only a super admin can use the Script Console." });
  next();
});

const uid = (req) => Number(req.user?.userId ?? req.user?.id);
const who = (req) => req.user?.email || req.user?.name || String(uid(req));
const fail = (res, err) => res.status(err.status || 500).json({ error: err.status ? err.message : "Something went wrong." });

router.use((req, res, next) => {
  try { req.encKey = vault.serverEncKey(); } catch (err) { return fail(res, err); }
  res.set("Cache-Control", "no-store");
  next();
});

/** Is a script running (so a reopened page can attach to it)? */
router.get("/status", (req, res) => {
  const active = runner.running();
  res.json({ running: active ? { id: active.id, startedAt: active.startedAt, name: active.name } : null });
});

// Saved scripts
const cleanLibrary = (b) => {
  const name = String(b?.name ?? "").trim();
  const script = String(b?.script ?? "");
  if (!name || name.length > 200) throw Object.assign(new Error("Give the script a name (up to 200 characters)."), { status: 400 });
  if (!script.trim()) throw Object.assign(new Error("The script is empty."), { status: 400 });
  if (script.length > runner.MAX_SCRIPT) throw Object.assign(new Error("The script is too long."), { status: 400 });
  const env = Object.entries(runner.parseEnv(b?.env)).map(([key, value]) => ({ key, value }));
  return { name, description: String(b?.description ?? "").trim().slice(0, 500), script, env };
};
const dupName = (err) => (err?.number === 2627 || err?.number === 2601 ? Object.assign(new Error("A saved script with that name already exists."), { status: 409 }) : err);

router.get("/library", async (req, res) => {
  try { res.json(await store.listLibrary(req.encKey)); } catch (err) { fail(res, err); }
});
router.post("/library", async (req, res) => {
  try { res.status(201).json({ id: await store.saveLibrary(req.encKey, { ...cleanLibrary(req.body), by: who(req) }) }); } catch (err) { fail(res, dupName(err)); }
});
router.put("/library/:id", async (req, res) => {
  try {
    const id = await store.saveLibrary(req.encKey, { ...cleanLibrary(req.body), id: parseInt(req.params.id, 10), by: who(req) });
    if (!id) return res.status(404).json({ error: "Saved script not found." });
    res.json({ id });
  } catch (err) { fail(res, dupName(err)); }
});
router.delete("/library/:id", async (req, res) => {
  try {
    if (!(await store.deleteLibrary(parseInt(req.params.id, 10)))) return res.status(404).json({ error: "Saved script not found." });
    res.json({ ok: true });
  } catch (err) { fail(res, err); }
});

// Runs
router.post("/run", async (req, res) => {
  try {
    const script = req.body?.script;
    const env = req.body?.env;
    const name = String(req.body?.name ?? "").trim().slice(0, 200) || null;
    const minutes = Number(req.body?.timeoutMinutes);
    const id = runner.newRunId();
    runner.parseEnv(env); // validate before anything is written
    if (typeof script !== "string" || !script.trim()) return res.status(400).json({ error: "There is no script to run." });
    if (runner.running()) return res.status(409).json({ error: "A script is already running. Stop it or wait for it to finish." });

    const encKey = req.encKey;
    const user = { id: uid(req), email: who(req) };
    // 4. The record comes first: if it cannot be written the script does not run.
    await store.insertRun(encKey, { id, user, name, script, env: runner.parseEnv(env) });
    const run = runner.start({
      id, script, env, user, name, timeoutMs: Number.isFinite(minutes) ? minutes * 60_000 : undefined,
      onFinish: (r) => { store.finishRun(encKey, r, runner.outputText(r)).catch((e) => console.error("[script-console] could not record the end of run", r.id, e.message)); },
    });
    res.status(202).json({ id: run.id, startedAt: run.startedAt });
  } catch (err) { fail(res, err); }
});

router.get("/runs/:id", (req, res) => {
  const run = runner.get(req.params.id);
  if (!run) return res.status(404).json({ error: "That run is no longer in memory - open it from History." });
  res.json(runner.view(run, Math.max(0, parseInt(req.query.from, 10) || 0)));
});

router.post("/runs/:id/kill", (req, res) => {
  if (!runner.kill(req.params.id, who(req))) return res.status(404).json({ error: "That run is not running." });
  res.json({ ok: true });
});

// History
router.get("/history", async (req, res) => {
  try {
    await store.markInterrupted(runner.running()?.id);
    res.json(await store.listRuns(parseInt(req.query.limit, 10) || 50));
  } catch (err) { fail(res, err); }
});
router.get("/history/:id", async (req, res) => {
  try {
    const run = await store.getRun(req.encKey, String(req.params.id).slice(0, 40));
    if (!run) return res.status(404).json({ error: "Run not found." });
    res.json(run);
  } catch (err) { fail(res, err); }
});

module.exports = router;
