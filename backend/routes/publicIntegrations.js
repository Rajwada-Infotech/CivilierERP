/**
 * Addresses Meta and Google call — no staff login, each request proves itself:
 *  - GET  /oauth/callback          — back from "Connect with Google / Facebook"; the signed state names the connection.
 *  - GET  /meta-leads/:channelId   — Meta's handshake (verify token).
 *  - POST /meta-leads/:channelId   — a lead-form submission; signed with the app secret.
 *  - GET/POST /ad-set-leads/:token — one Sales Automation ad set's own address (services/adSetLeadWebhook.js).
 */
const express = require("express");
const rateLimit = require("../middleware/rateLimiter");
const { getPool } = require("../db");
const { parseId } = require("../middleware/validateRequest");
const { readState, finish } = require("../services/integrationOAuth");
const { parseSettings } = require("../services/integrationConnections");
const { verifyHandshake, signatureValid, processDelivery, loadConnection } = require("../services/metaLeadWebhook");
const adSetLeads = require("../services/adSetLeadWebhook");

const router = express.Router();
const apiRateLimit = require("../middleware/apiRateLimit");
router.use(apiRateLimit);
router.use(rateLimit({ windowMs: 60_000, max: 300, standardHeaders: true, legacyHeaders: false }));

// Back to Admin → Integrations with the outcome in the address (the page shows it).
const backTo = (returnTo, params) => {
  const u = new URL(returnTo);
  Object.entries(params).forEach(([k, v]) => u.searchParams.set(k, v));
  return u.toString();
};

router.get("/oauth/callback", async (req, res) => {
  let state;
  try {
    state = readState(req.query.state);
  } catch {
    return res.status(400).send("This sign-in link has expired or is not valid. Go back to Admin → Integrations and press Connect again.");
  }
  if (req.query.error) {
    return res.redirect(backTo(state.returnTo, { connectError: String(req.query.error_description || req.query.error).slice(0, 200) }));
  }
  try {
    await finish(getPool(), state, String(req.query.code || ""));
    res.redirect(backTo(state.returnTo, { connected: String(state.cid) }));
  } catch (err) {
    console.error("[public-integrations] oauth callback:", err.message);
    res.redirect(backTo(state.returnTo, { connectError: String(err.body?.error_description || err.body?.error?.message || err.message).slice(0, 200) }));
  }
});

router.get("/meta-leads/:channelId", async (req, res) => {
  const id = parseId(req.params.channelId);
  if (id === null) return res.sendStatus(404);
  try {
    const challenge = await verifyHandshake(getPool(), id, req.query);
    if (challenge === null) return res.sendStatus(403);
    // Meta's hub.challenge is a plain token; echo it back only if it is one, as text.
    if (!/^[A-Za-z0-9_-]{1,200}$/.test(challenge)) return res.sendStatus(400);
    return res.type("text/plain").send(challenge);
  } catch (err) {
    console.error("[public-integrations] meta handshake:", err.message);
    res.sendStatus(500);
  }
});

router.post("/meta-leads/:channelId", async (req, res) => {
  const id = parseId(req.params.channelId);
  if (id === null) return res.sendStatus(404);
  try {
    const pool = getPool();
    const conn = await loadConnection(pool, id);
    if (!conn) return res.sendStatus(404);
    if (!signatureValid(parseSettings(conn.ConnSettingsJson).appSecret, req.rawBody, req.get("x-hub-signature-256"))) {
      return res.sendStatus(403);
    }
    // Answer at once — Meta retries slow deliveries — then read and create the leads.
    res.sendStatus(200);
    processDelivery(pool, id, req.body).catch((err) => console.error("[public-integrations] meta leads:", err.message));
  } catch (err) {
    console.error("[public-integrations] meta leads:", err.message);
    if (!res.headersSent) res.sendStatus(500);
  }
});

// A token that isn't a real ad set's answers 404 the same as one that never existed.
router.get("/ad-set-leads/:token", async (req, res) => {
  try {
    const token = String(req.params.token || "");
    const adSet = await adSetLeads.findAdSet(getPool(), token);
    if (!adSet) return res.sendStatus(404);
    // Meta's handshake: the token in the address doubles as the verify token.
    if (req.query["hub.mode"] === "subscribe" && req.query["hub.verify_token"] === token) {
      const challenge = String(req.query["hub.challenge"] || "");
      if (!/^[A-Za-z0-9_-]{1,200}$/.test(challenge)) return res.sendStatus(400);
      return res.type("text/plain").send(challenge);
    }
    // Opened in a browser / tested by a connector: confirm the address is live (reveals nothing else).
    res.json({ ok: true, adSet: adSet.Name });
  } catch (err) {
    console.error("[public-integrations] ad-set handshake:", err.message);
    res.sendStatus(500);
  }
});

router.post("/ad-set-leads/:token", async (req, res) => {
  try {
    const pool = getPool();
    const adSet = await adSetLeads.findAdSet(pool, String(req.params.token || ""));
    if (!adSet) return res.sendStatus(404);
    // Meta's own delivery: proved by the app secret, answered at once, read afterwards.
    if (Array.isArray(req.body?.entry)) {
      if (!(await adSetLeads.metaDeliveryValid(pool, adSet, req.rawBody, req.get("x-hub-signature-256")))) return res.sendStatus(403);
      res.sendStatus(200);
      adSetLeads.processMeta(pool, adSet, req.body).catch((err) => console.error("[public-integrations] ad-set meta leads:", err.message));
      return;
    }
    const out = await adSetLeads.receivePlain(pool, adSet, req.body);
    res.status(out.http).json(out.body);
  } catch (err) {
    console.error("[public-integrations] ad-set leads:", err.message);
    if (!res.headersSent) res.status(500).json({ ok: false, error: "Couldn't save the lead. Try again." });
  }
});

module.exports = router;
