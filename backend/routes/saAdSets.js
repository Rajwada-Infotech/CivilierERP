/**
 * Ad Sets (Campaign -> Ad Set -> Ad). Each ad set has its own secret lead address
 * (POST /api/public/ad-set-leads/:token, see services/adSetLeadWebhook.js) that is pasted into
 * the matching ad set in Meta; leads arriving on it are recorded against this ad set.
 * Same rights as the Ad Master ("sa-ads").
 */
const express = require("express");
const { getPool, sql } = require("../db");
const authMiddleware = require("../middleware/auth");
const { requirePageRight } = require("../middleware/requirePageRight");
const { newToken } = require("../services/adSetLeadWebhook");
const { LEAD_RESULT_SQL } = require("../constants/saStatuses");

const router = express.Router();
const apiRateLimit = require("../middleware/apiRateLimit");
router.use(apiRateLimit);
router.use(authMiddleware);

const STATUSES = ["Active", "Paused", "Completed"];
const idOf = (v) => {
  const n = parseInt(v, 10);
  return Number.isInteger(n) && n > 0 ? n : null;
};
const clean = (v, max) => {
  const t = v == null ? "" : String(v).trim();
  return t ? t.slice(0, max) : null;
};

// Lead figures per ad set (the lead's own AdSetId); the webhook token is never part of a list.
const LIST_SQL = `
  SELECT
    s.Id, s.CampaignId, c.Name AS CampaignName, c.PlatformId, p.Name AS PlatformName,
    s.Name, s.ExternalCampaignId, s.ExternalAdSetId, s.Budget, s.Status, s.IsActive, s.LastLeadAt,
    (SELECT COUNT(*) FROM dbo.SaAd a WHERE a.AdSetId = s.Id AND a.IsActive = 1) AS TotalAds,
    (SELECT COUNT(*) FROM dbo.SaLead l WHERE l.AdSetId = s.Id AND l.IsActive = 1) AS TotalLeads
  FROM dbo.SaAdSet s
  JOIN dbo.SaCampaign c ON c.Id = s.CampaignId
  LEFT JOIN dbo.SaSocialMediaPlatform p ON p.Id = c.PlatformId
  WHERE s.IsActive = 1
`;

router.get("/", requirePageRight("sa-ads", "view"), async (req, res) => {
  try {
    const campaignId = idOf(req.query.campaignId);
    const r = await getPool().request().input("cid", sql.Int, campaignId)
      .query(`${LIST_SQL} AND (@cid IS NULL OR s.CampaignId = @cid) ORDER BY s.CreatedAt DESC`);
    res.json(r.recordset);
  } catch (err) {
    console.error("[sa-ad-sets] GET error:", err.message);
    res.status(500).json({ error: "Couldn't load the ad sets." });
  }
});

/**
 * GET /report?from=&to=&campaignId=
 * Leads per ad set (all-time and within the dates), how far they got, and a row for ad leads
 * that arrived with no ad set. Registered before /:id.
 */
router.get("/report", requirePageRight("sa-ads", "view"), async (req, res) => {
  try {
    const from = clean(req.query.from, 10);
    const to = clean(req.query.to, 10);
    const campaignId = idOf(req.query.campaignId);
    const r = await getPool().request()
      .input("from", sql.Date, from && /^\d{4}-\d{2}-\d{2}$/.test(from) ? from : null)
      .input("to", sql.Date, to && /^\d{4}-\d{2}-\d{2}$/.test(to) ? to : null)
      .input("cid", sql.Int, campaignId)
      .query(`
        SELECT s.Id AS AdSetId, s.Name AS AdSetName, s.ExternalAdSetId, s.ExternalCampaignId, s.Status AS AdSetStatus,
               c.Id AS CampaignId, c.Name AS CampaignName, p.Name AS PlatformName,
               COUNT(l.Id) AS Leads,
               COALESCE(SUM(CASE WHEN l.Status = 'New' THEN 1 ELSE 0 END), 0) AS NewLeads,
               COALESCE(SUM(l.Poor), 0) AS Poor, COALESCE(SUM(l.Reached), 0) AS Reached, COALESCE(SUM(l.Visited), 0) AS Visited, COALESCE(SUM(l.Booked), 0) AS Booked,
               MIN(l.CreatedAt) AS FirstLeadAt, MAX(l.CreatedAt) AS LastLeadAt
        FROM dbo.SaAdSet s
        JOIN dbo.SaCampaign c ON c.Id = s.CampaignId
        LEFT JOIN dbo.SaSocialMediaPlatform p ON p.Id = c.PlatformId
        LEFT JOIN (${LEAD_RESULT_SQL}) l ON l.AdSetId = s.Id
          AND (@from IS NULL OR l.CreatedAt >= @from) AND (@to IS NULL OR l.CreatedAt < DATEADD(DAY, 1, @to))
        WHERE s.IsActive = 1 AND (@cid IS NULL OR s.CampaignId = @cid)
        GROUP BY s.Id, s.Name, s.ExternalAdSetId, s.ExternalCampaignId, s.Status, c.Id, c.Name, p.Name
        ORDER BY COUNT(l.Id) DESC, s.Name
      `);
    const unassigned = await getPool().request()
      .input("from", sql.Date, from && /^\d{4}-\d{2}-\d{2}$/.test(from) ? from : null)
      .input("to", sql.Date, to && /^\d{4}-\d{2}-\d{2}$/.test(to) ? to : null)
      .input("cid", sql.Int, campaignId)
      .query(`
        SELECT COUNT(*) AS Leads FROM dbo.SaLead l
        WHERE l.IsActive = 1 AND l.SourceType = 'Ad' AND l.AdSetId IS NULL
          AND (@cid IS NULL OR l.CampaignId = @cid)
          AND (@from IS NULL OR l.CreatedAt >= @from) AND (@to IS NULL OR l.CreatedAt < DATEADD(DAY, 1, @to))
      `);
    res.json({ rows: r.recordset, noAdSetLeads: unassigned.recordset[0]?.Leads || 0 });
  } catch (err) {
    console.error("[sa-ad-sets] report error:", err.message);
    res.status(500).json({ error: "Couldn't load the ad set report." });
  }
});

/** The secret token of one ad set — only to someone who may edit ads (it is the address's whole secret). */
router.get("/:id/webhook", requirePageRight("sa-ads", "edit"), async (req, res) => {
  const id = idOf(req.params.id);
  if (!id) return res.status(400).json({ error: "Invalid ad set." });
  try {
    const r = await getPool().request().input("id", sql.Int, id)
      .query("SELECT WebhookToken, LastLeadAt FROM dbo.SaAdSet WHERE Id = @id AND IsActive = 1");
    if (!r.recordset[0]) return res.status(404).json({ error: "Ad set not found." });
    res.json({ token: r.recordset[0].WebhookToken, path: `/api/public/ad-set-leads/${r.recordset[0].WebhookToken}`, lastLeadAt: r.recordset[0].LastLeadAt });
  } catch (err) {
    console.error("[sa-ad-sets] webhook error:", err.message);
    res.status(500).json({ error: "Couldn't load the lead address." });
  }
});

/** A new secret: the old address stops working at once, so the one in Meta must be replaced. */
router.post("/:id/regenerate-token", requirePageRight("sa-ads", "edit"), async (req, res) => {
  const id = idOf(req.params.id);
  if (!id) return res.status(400).json({ error: "Invalid ad set." });
  try {
    const token = newToken();
    const r = await getPool().request()
      .input("id", sql.Int, id).input("t", sql.NVarChar(64), token).input("ub", sql.Int, req.user?.userId || null)
      .query("UPDATE dbo.SaAdSet SET WebhookToken = @t, UpdatedBy = @ub, UpdatedAt = SYSDATETIME() WHERE Id = @id AND IsActive = 1");
    if (!r.rowsAffected[0]) return res.status(404).json({ error: "Ad set not found." });
    res.json({ token, path: `/api/public/ad-set-leads/${token}` });
  } catch (err) {
    console.error("[sa-ad-sets] regenerate error:", err.message);
    res.status(500).json({ error: "Couldn't create a new lead address." });
  }
});

function readBody(b) {
  const out = {
    CampaignId: idOf(b.CampaignId),
    Name: clean(b.Name, 200),
    ExternalCampaignId: clean(b.ExternalCampaignId, 100),
    ExternalAdSetId: clean(b.ExternalAdSetId, 100),
    Budget: Number(b.Budget) >= 0 ? Number(b.Budget) : 0,
    Status: STATUSES.includes(b.Status) ? b.Status : "Active",
  };
  if (!out.Name) return { error: "Ad set name is required." };
  if (!out.CampaignId) return { error: "Choose the campaign this ad set belongs to." };
  return { value: out };
}

const dupMessage = "Another ad set already uses this Meta Ad Set ID.";

router.post("/", requirePageRight("sa-ads", "create"), async (req, res) => {
  const { value, error } = readBody(req.body || {});
  if (error) return res.status(400).json({ error });
  try {
    const pool = getPool();
    const camp = await pool.request().input("c", sql.Int, value.CampaignId).query("SELECT 1 AS ok FROM dbo.SaCampaign WHERE Id = @c AND IsActive = 1");
    if (!camp.recordset.length) return res.status(400).json({ error: "That campaign doesn't exist or is switched off." });
    const r = await pool.request()
      .input("c", sql.Int, value.CampaignId).input("n", sql.NVarChar(200), value.Name)
      .input("xc", sql.NVarChar(100), value.ExternalCampaignId).input("xs", sql.NVarChar(100), value.ExternalAdSetId)
      .input("b", sql.Decimal(18, 2), value.Budget).input("st", sql.NVarChar(20), value.Status)
      .input("t", sql.NVarChar(64), newToken()).input("cb", sql.Int, req.user?.userId || null)
      .query(`
        INSERT INTO dbo.SaAdSet (CampaignId, Name, ExternalCampaignId, ExternalAdSetId, Budget, Status, WebhookToken, CreatedBy)
        OUTPUT INSERTED.Id
        VALUES (@c, @n, @xc, @xs, @b, @st, @t, @cb)
      `);
    res.json({ message: "Ad set added", id: r.recordset[0].Id });
  } catch (err) {
    if (err.number === 2601 || err.number === 2627) return res.status(400).json({ error: dupMessage });
    console.error("[sa-ad-sets] POST error:", err.message);
    res.status(500).json({ error: "Couldn't add the ad set." });
  }
});

router.put("/:id", requirePageRight("sa-ads", "edit"), async (req, res) => {
  const id = idOf(req.params.id);
  if (!id) return res.status(400).json({ error: "Invalid ad set." });
  const { value, error } = readBody(req.body || {});
  if (error) return res.status(400).json({ error });
  try {
    const r = await getPool().request()
      .input("id", sql.Int, id).input("c", sql.Int, value.CampaignId).input("n", sql.NVarChar(200), value.Name)
      .input("xc", sql.NVarChar(100), value.ExternalCampaignId).input("xs", sql.NVarChar(100), value.ExternalAdSetId)
      .input("b", sql.Decimal(18, 2), value.Budget).input("st", sql.NVarChar(20), value.Status)
      .input("ub", sql.Int, req.user?.userId || null)
      .query(`
        UPDATE dbo.SaAdSet SET CampaignId = @c, Name = @n, ExternalCampaignId = @xc, ExternalAdSetId = @xs,
          Budget = @b, Status = @st, UpdatedBy = @ub, UpdatedAt = SYSDATETIME()
        WHERE Id = @id AND IsActive = 1
      `);
    if (!r.rowsAffected[0]) return res.status(404).json({ error: "Ad set not found." });
    res.json({ message: "Ad set updated" });
  } catch (err) {
    if (err.number === 2601 || err.number === 2627) return res.status(400).json({ error: dupMessage });
    console.error("[sa-ad-sets] PUT error:", err.message);
    res.status(500).json({ error: "Couldn't update the ad set." });
  }
});

// Switching an ad set off keeps its leads (they keep the link) and stops its address from accepting more.
router.delete("/:id", requirePageRight("sa-ads", "delete"), async (req, res) => {
  const id = idOf(req.params.id);
  if (!id) return res.status(400).json({ error: "Invalid ad set." });
  try {
    const pool = getPool();
    const r = await pool.request().input("id", sql.Int, id).input("ub", sql.Int, req.user?.userId || null).query(`
      UPDATE dbo.SaAdSet SET IsActive = 0, UpdatedBy = @ub, UpdatedAt = SYSDATETIME() WHERE Id = @id AND IsActive = 1;
      UPDATE dbo.SaAd SET AdSetId = NULL WHERE AdSetId = @id;
    `);
    if (!r.rowsAffected[0]) return res.status(404).json({ error: "Ad set not found." });
    res.json({ message: "Ad set deleted" });
  } catch (err) {
    console.error("[sa-ad-sets] DELETE error:", err.message);
    res.status(500).json({ error: "Couldn't delete the ad set." });
  }
});

module.exports = router;
