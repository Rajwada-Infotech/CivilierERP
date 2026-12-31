const express = require("express");
const { getPool, sql } = require("../db");
const { INDIA_TODAY_SQL, inDaysSql, indiaDaySql, utcAtSql, CAMPAIGN_BILL_SQL, CAMPAIGN_SPEND_SQL, LEAD_RESULTS, LEAD_RESULT_SQL } = require("../constants/saStatuses");
const authMiddleware = require("../middleware/auth");
const { requirePageRight, requireAnyPageRight } = require("../middleware/requirePageRight");
const { cache } = require("../middleware/cache");
const { bumpCacheVersion } = require("../redis");
const { getNextDocNumber } = require("../services/docNumber");
const { readLimits } = require("./saTeams");
const { FREE_UNIT_SQL } = require("./unitMatrix");
const { parseId } = require("../middleware/validateRequest");

const router = express.Router();
const apiRateLimit = require("../middleware/apiRateLimit");
router.use(apiRateLimit);
router.use(authMiddleware);

bumpCacheVersion("sa-campaigns").catch(() => {});

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const dayOf = (v) => (typeof v === "string" && ISO_DAY.test(v) ? v : null);
const RESULT_KEYS = Object.keys(LEAD_RESULTS);
const DAY = 86400000;
/** How many weeks of leads a campaign shows, this week last. */
const WEEKS = 12;
const daysSince = (d, now) => (d ? Math.max(0, Math.floor((now - new Date(d)) / DAY)) : null);
const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * What a campaign needs, and the numbers behind it. Judged on all its leads so far, however long they take to book;
 * never on a few of them: under the limits of Setup it says it is too early. `average` is what one booking costs over
 * every campaign, null when unknown.
 */
function campaignAdvice(c, limits, average, now = Date.now()) {
  const say = (key, why) => ({ Advice: key, AdviceWhy: why });
  if (c.Status !== "Active") return say(null, null);
  // It starts at midnight in India.
  const start = c.StartDate ? new Date(c.StartDate) - 330 * 60000 : null;
  const age = daysSince(start ?? c.CreatedAt, now);
  const quiet = daysSince(c.LastLeadAt || (start ?? c.CreatedAt), now);
  if (start !== null && start > now) return say("early", "Not started yet");
  if (quiet >= limits.quietDays) {
    return say("review", c.Leads ? `No lead for ${count(quiet, "day")}` : `No leads in ${count(quiet, "day")}${c.Spent > 0 ? ", and money is being spent" : ""}`);
  }
  if (c.Leads < limits.minLeads) return say("early", `${count(c.Leads, "lead")} so far. Advice starts at ${limits.minLeads}`);
  if ((c.Poor / c.Leads) * 100 >= limits.poorPercent) return say("audience", `${c.Poor} of ${c.Leads} leads are poor`);
  if (c.Booked) {
    const each = c.Spent > 0 ? c.Spent / c.Booked : null;
    if (each === null) return say("promising", `${count(c.Booked, "booking")}. No spend is entered, so its cost can't be compared`);
    if (average === null || each <= average) return say("more", `${count(c.Booked, "booking")} at a cost no higher than the average campaign`);
    return say("promising", `${count(c.Booked, "booking")}, each costing more than the average campaign`);
  }
  if (age >= limits.bookingDays) return say("review", `${count(c.Leads, "lead")} in ${count(age, "day")} and no booking`);
  return c.Visited ? say("promising", `${count(c.Visited, "lead")} visited, no booking yet`) : say("early", `Running ${count(age, "day")}. Bookings are judged after ${limits.bookingDays}`);
}

/**
 * Every campaign with its results. With dates, `Period` holds the leads that came in those dates (and what became of
 * them since) and the bills dated in them; the other figures, and the advice, are always of the whole campaign.
 */
async function campaignFigures(pool, { from = null, to = null, all = false } = {}) {
  const inDates = inDaysSql("r.CreatedAt");
  const sums = (prefix, cond) => [...RESULT_KEYS, "BookingValue", "Received"].map((k) => `SUM(CASE WHEN ${cond} THEN r.${k} ELSE 0 END) AS ${prefix}${k}`).join(", ");
  const [rows, limits, weekly] = await Promise.all([
    pool.request().input("from", sql.Date, from).input("to", sql.Date, to).query(`
      WITH spend AS (${CAMPAIGN_SPEND_SQL}),
      r AS (${LEAD_RESULT_SQL}),
      won AS (
        SELECT r.CampaignId, COUNT(*) AS Leads, MAX(r.CreatedAt) AS LastLeadAt, ${sums("", "1 = 1")},
          SUM(CASE WHEN ${inDates} THEN 1 ELSE 0 END) AS P_Leads, ${sums("P_", inDates)}
        FROM r WHERE r.CampaignId IS NOT NULL GROUP BY r.CampaignId)
      SELECT c.Id, c.CampaignCode, c.Name, c.Objective, c.PlatformId, p.Name AS PlatformName, c.StartDate, c.EndDate, c.Budget, c.Status,
        c.MarketingManagerId, mgr.name AS MarketingManagerName, c.ProjectId, pr.name AS ProjectName, c.UnitType, c.IsActive, ${utcAtSql("c.CreatedAt")} AS CreatedAt, c.UpdatedAt,
        ISNULL(s.TotalAds, 0) AS TotalAds, (SELECT COUNT(*) FROM dbo.SaAdSet st WHERE st.CampaignId = c.Id AND st.IsActive = 1) AS TotalAdSets,
        ISNULL(s.CostSpent, 0) AS Spent, bill.Bills, bill.P_Spent,
        ${utcAtSql("won.LastLeadAt")} AS LastLeadAt, ISNULL(won.Leads, 0) AS Leads, ISNULL(won.P_Leads, 0) AS P_Leads,
        ${[...RESULT_KEYS, "BookingValue", "Received"].flatMap((k) => [k, `P_${k}`]).map((k) => `ISNULL(won.${k}, 0) AS ${k}`).join(", ")},
        -- Days run so far: an end date ahead is not counted yet.
        CASE WHEN c.StartDate <= ${INDIA_TODAY_SQL} THEN DATEDIFF(DAY, c.StartDate, CASE WHEN c.EndDate < ${INDIA_TODAY_SQL} THEN c.EndDate ELSE ${INDIA_TODAY_SQL} END) + 1 END AS ActiveDays
      FROM dbo.SaCampaign c
      LEFT JOIN dbo.SaSocialMediaPlatform p ON p.Id = c.PlatformId
      LEFT JOIN dbo.Users mgr ON mgr.id = c.MarketingManagerId
      LEFT JOIN dbo.enterprise pr ON pr.id = c.ProjectId
      LEFT JOIN spend s ON s.CampaignId = c.Id
      LEFT JOIN won ON won.CampaignId = c.Id
      OUTER APPLY (SELECT COUNT(*) AS Bills, SUM(CASE WHEN (@from IS NULL OR e.EDocDate >= @from) AND (@to IS NULL OR e.EDocDate <= @to) THEN ISNULL(e.ENetAmount, e.EAmount) ELSE 0 END) AS P_Spent
        FROM dbo.ExpenseBooking e WHERE e.SaCampaignId = c.Id AND ${CAMPAIGN_BILL_SQL}) bill
      WHERE ${all ? "1 = 1" : "c.IsActive = 1"}
      ORDER BY c.CreatedAt DESC`),
    readLimits(pool),
    pool.request().input("weeks", sql.Int, WEEKS).query(`
      SELECT l.CampaignId, DATEDIFF(DAY, ${indiaDaySql("l.CreatedAt")}, ${INDIA_TODAY_SQL}) / 7 AS WeeksAgo, COUNT(*) AS Leads FROM dbo.SaLead l
      WHERE l.IsActive = 1 AND l.CampaignId IS NOT NULL AND l.CreatedAt > DATEADD(DAY, -7 * @weeks, SYSDATETIME())
      GROUP BY l.CampaignId, DATEDIFF(DAY, ${indiaDaySql("l.CreatedAt")}, ${INDIA_TODAY_SQL}) / 7`),
  ]);
  const weeksOf = new Map();
  for (const w of weekly.recordset) {
    if (w.WeeksAgo < 0 || w.WeeksAgo >= WEEKS) continue;
    if (!weeksOf.has(w.CampaignId)) weeksOf.set(w.CampaignId, Array(WEEKS).fill(0));
    weeksOf.get(w.CampaignId)[WEEKS - 1 - w.WeeksAgo] = w.Leads;
  }
  const list = rows.recordset;
  const paid = list.filter((c) => c.Booked > 0 && c.Spent > 0);
  const average = paid.length ? paid.reduce((n, c) => n + c.Spent, 0) / paid.reduce((n, c) => n + c.Booked, 0) : null;
  const dated = !!(from || to);
  return list.map((row) => {
    const c = { ...row };
    const Period = { Leads: c.P_Leads, Spent: dated ? c.P_Spent || 0 : c.Spent };
    for (const k of [...RESULT_KEYS, "BookingValue", "Received"]) { Period[k] = c[`P_${k}`]; delete c[`P_${k}`]; }
    delete c.P_Leads; delete c.P_Spent; delete c.Bills;
    // Spend typed on the ads carries no date, so it can't be put in a period.
    return { ...c, Period, Weeks: weeksOf.get(row.Id) ?? Array(WEEKS).fill(0), UndatedSpend: dated && !row.Bills && row.Spent > 0, ...campaignAdvice(c, limits, average) };
  });
}

// Ad Sets and Ads open inside this page, so the ads right opens it too.
const readCampaigns = requireAnyPageRight(["sa-campaigns", "sa-ads"], "view");

// GET /?from=&to= — every campaign with its results
router.get(
  "/",
  readCampaigns,
  // Spend comes from Finance and results from CRM, so any saved change refreshes it.
  cache("sa-campaigns", 300, { dropOnAnyWrite: true }),
  async (req, res) => {
    try {
      res.json(await campaignFigures(getPool(), { from: dayOf(req.query.from), to: dayOf(req.query.to) }));
    } catch (err) {
      console.error("[sa-campaigns] GET error:", err.message);
      res.status(500).json({ error: "Couldn't load the campaigns." });
    }
  },
);

// GET /projects — what a campaign can advertise
router.get("/projects", readCampaigns, async (req, res) => {
  try {
    const r = await getPool().request().query("SELECT id AS Id, name AS Name FROM dbo.enterprise WHERE business_type = 'P' AND ISNULL(discontinue, 0) = 0 ORDER BY name");
    res.json(r.recordset);
  } catch (err) {
    console.error("[sa-campaigns] GET /projects error:", err.message);
    res.status(500).json({ error: "Couldn't load the projects." });
  }
});

// GET /unadvertised — unsold units, by project and type, that no running campaign is for
router.get("/unadvertised", readCampaigns, cache("sa-campaigns-unsold", 300, { dropOnAnyWrite: true }), async (req, res) => {
  try {
    const r = await getPool().request().query(`
      SELECT TOP 24 x.ProjectId, x.ProjectName, x.UnitType, COUNT(*) AS Unsold
      FROM (SELECT u.ProjectId, pr.name AS ProjectName, COALESCE(NULLIF(LTRIM(RTRIM(u.UnitType)), ''), k.Name, u.UnitKind) AS UnitType
        FROM dbo.UnitMaster u
        JOIN dbo.enterprise pr ON pr.id = u.ProjectId AND pr.business_type = 'P' AND ISNULL(pr.discontinue, 0) = 0
        LEFT JOIN dbo.CrmConstructedAssetKind k ON k.Code = u.UnitKind
        WHERE ${FREE_UNIT_SQL}) x
      WHERE NOT EXISTS (SELECT 1 FROM dbo.SaCampaign c WHERE c.IsActive = 1 AND c.Status = 'Active' AND c.ProjectId = x.ProjectId AND (c.UnitType IS NULL OR c.UnitType = x.UnitType))
      GROUP BY x.ProjectId, x.ProjectName, x.UnitType ORDER BY COUNT(*) DESC, x.ProjectName`);
    res.json(r.recordset);
  } catch (err) {
    console.error("[sa-campaigns] GET /unadvertised error:", err.message);
    res.status(500).json({ error: "Couldn't load the unsold units." });
  }
});

// GET /:id/detail — why its leads were lost, and the Finance bills that name it
router.get("/:id/detail", readCampaigns, async (req, res) => {
  try {
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const [lost, bills] = await Promise.all([
      getPool().request().input("id", sql.Int, id).query(`
        SELECT ISNULL(l.LostReason, 'No reason saved') AS Reason, COUNT(*) AS Leads, MAX(CASE WHEN ${LEAD_RESULTS.Poor} THEN 1 ELSE 0 END) AS Poor
        FROM dbo.SaLead l WHERE l.CampaignId = @id AND l.IsActive = 1 AND l.Status = 'Lost'
        GROUP BY l.LostReason ORDER BY COUNT(*) DESC, Reason`),
      getPool().request().input("id", sql.Int, id).query(`
        SELECT e.EId AS Id, e.EDocNo AS DocNo, e.EDocDate AS DocDate, e.EName AS Name, ISNULL(e.ENetAmount, e.EAmount) AS Amount, e.EStatus AS Status
        FROM dbo.ExpenseBooking e WHERE e.SaCampaignId = @id AND ${CAMPAIGN_BILL_SQL} ORDER BY e.EDocDate DESC, e.EId DESC`),
    ]);
    res.json({ lost: lost.recordset, bills: bills.recordset });
  } catch (err) {
    console.error("[sa-campaigns] GET detail error:", err.message);
    res.status(500).json({ error: "Couldn't load the campaign." });
  }
});

// GET /platforms (dropdown)
router.get(
  "/platforms",
  requirePageRight("sa-campaigns", "view"),
  cache("sa-campaigns-platforms", 600, { dropOnAnyWrite: true }),
  async (req, res) => {
    try {
      const pool = getPool();
      const result = await pool.request().query(`
        SELECT Id, Name
        FROM dbo.SaSocialMediaPlatform
        WHERE IsActive = 1
        ORDER BY Name
      `);
      res.json(result.recordset);
    } catch (err) {
      console.error("[sa-campaigns] GET /platforms error:", err.message);
      res.status(500).json({ error: "Internal server error" });
    }
  },
);

// GET /dropdown
router.get(
  "/dropdown",
  // Finance names the campaign on a bill.
  requireAnyPageRight(["sa-campaigns", "expense-booking"], "view"),
  cache("sa-campaigns-dropdown", 600, { dropOnAnyWrite: true }),
  async (req, res) => {
    try {
      const pool = getPool();
      const result = await pool.request().query(`
        SELECT Id, Name, CampaignCode, PlatformId
        FROM dbo.SaCampaign
        WHERE IsActive = 1
        ORDER BY CampaignCode, Name
      `);
      res.json(result.recordset);
    } catch (err) {
      console.error("[sa-campaigns] GET /dropdown error:", err.message);
      res.status(500).json({ error: "Internal server error" });
    }
  },
);

// POST /
router.post(
  "/",
  requirePageRight("sa-campaigns", "create"),
  async (req, res) => {
    const {
      CampaignCode,
      Name,
      Objective,
      PlatformId,
      StartDate,
      EndDate,
      Budget,
      Status,
      MarketingManagerId,
      IsActive,
      ProjectId,
      UnitType,
    } = req.body;
    const createdBy = req.user?.userId || null;

    if (!Name || !String(Name).trim()) {
      return res.status(400).json({ error: "Name is required" });
    }
    if (!PlatformId) {
      return res.status(400).json({ error: "PlatformId is required" });
    }

    try {
      const pool = getPool();
      // System-assigned unique code (PREFIX-YYYY-00001) — a user-supplied
      // CampaignCode is honored only if given, otherwise auto-generated.
      const campaignCode = (CampaignCode && String(CampaignCode).trim())
        || await getNextDocNumber(pool, "CAM", "CAM");
      const added = await pool
        .request()
        .input("CampaignCode", sql.NVarChar(50), campaignCode)
        .input("Name", sql.NVarChar(200), Name)
        .input("Objective", sql.NVarChar(sql.MAX), Objective || null)
        .input("PlatformId", sql.Int, parseInt(PlatformId, 10))
        .input("StartDate", sql.Date, StartDate || null)
        .input("EndDate", sql.Date, EndDate || null)
        .input("Budget", sql.Decimal(18, 2), Budget || 0)
        .input("Status", sql.NVarChar(20), Status || "Active")
        .input(
          "MarketingManagerId",
          sql.Int,
          MarketingManagerId ? parseInt(MarketingManagerId, 10) : null,
        )
        .input("IsActive", sql.Bit, IsActive !== false ? 1 : 0)
        .input("ProjectId", sql.Int, parseId(ProjectId))
        .input("UnitType", sql.NVarChar(100), UnitType || null)
        .input("CreatedBy", sql.Int, createdBy)
        .input("CreatedAt", sql.DateTime2(3), new Date()).query(`
          INSERT INTO dbo.SaCampaign
            (CampaignCode, Name, Objective, PlatformId, StartDate, EndDate,
             Budget, Status, MarketingManagerId, IsActive, ProjectId, UnitType, CreatedBy, CreatedAt)
          VALUES
            (@CampaignCode, @Name, @Objective, @PlatformId, @StartDate, @EndDate,
             @Budget, @Status, @MarketingManagerId, @IsActive, @ProjectId, @UnitType, @CreatedBy, @CreatedAt);
          SELECT CAST(SCOPE_IDENTITY() AS INT) AS Id;
        `);
      await Promise.all([
        bumpCacheVersion("sa-campaigns"),
        bumpCacheVersion("sa-ads-campaigns"),
        bumpCacheVersion("sa-ads"),
      ]);
      res.json({ message: "Campaign added successfully", CampaignCode: campaignCode, Id: added.recordset?.[0]?.Id });
    } catch (err) {
      if (err.number === 2627 || err.number === 2601) {
        return res.status(400).json({ error: "Campaign code already exists" });
      }
      console.error("[sa-campaigns] POST error:", err.message);
      res.status(500).json({ error: "Internal server error" });
    }
  },
);

// PUT /:id
router.put(
  "/:id",
  requirePageRight("sa-campaigns", "edit"),
  async (req, res) => {
    const id = parseInt(req.params.id, 10);
    if (!Number.isFinite(id) || id <= 0) {
      return res.status(400).json({ error: "Invalid id" });
    }

    const {
      CampaignCode,
      Name,
      Objective,
      PlatformId,
      StartDate,
      EndDate,
      Budget,
      Status,
      MarketingManagerId,
      IsActive,
      ProjectId,
      UnitType,
    } = req.body;
    const updatedBy = req.user?.userId || null;

    if (!CampaignCode || !String(CampaignCode).trim()) {
      return res.status(400).json({ error: "CampaignCode is required" });
    }
    if (!Name || !String(Name).trim()) {
      return res.status(400).json({ error: "Name is required" });
    }
    if (!PlatformId) {
      return res.status(400).json({ error: "PlatformId is required" });
    }

    try {
      const pool = getPool();
      await pool
        .request()
        .input("Id", sql.Int, id)
        .input("CampaignCode", sql.NVarChar(50), CampaignCode)
        .input("Name", sql.NVarChar(200), Name)
        .input("Objective", sql.NVarChar(sql.MAX), Objective || null)
        .input("PlatformId", sql.Int, parseInt(PlatformId, 10))
        .input("StartDate", sql.Date, StartDate || null)
        .input("EndDate", sql.Date, EndDate || null)
        .input("Budget", sql.Decimal(18, 2), Budget || 0)
        .input("Status", sql.NVarChar(20), Status || "Active")
        .input(
          "MarketingManagerId",
          sql.Int,
          MarketingManagerId ? parseInt(MarketingManagerId, 10) : null,
        )
        .input("IsActive", sql.Bit, IsActive !== false ? 1 : 0)
        .input("ProjectId", sql.Int, parseId(ProjectId))
        .input("UnitType", sql.NVarChar(100), UnitType || null)
        .input("UpdatedBy", sql.Int, updatedBy)
        .input("UpdatedAt", sql.DateTime2(3), new Date()).query(`
          UPDATE dbo.SaCampaign SET
            CampaignCode       = @CampaignCode,
            Name               = @Name,
            Objective          = @Objective,
            PlatformId         = @PlatformId,
            StartDate          = @StartDate,
            EndDate            = @EndDate,
            Budget             = @Budget,
            Status             = @Status,
            MarketingManagerId = @MarketingManagerId,
            IsActive           = @IsActive,
            ${ProjectId === undefined ? "" : "ProjectId = @ProjectId,"}
            ${UnitType === undefined ? "" : "UnitType = @UnitType,"}
            UpdatedBy          = @UpdatedBy,
            UpdatedAt          = @UpdatedAt
          WHERE Id = @Id
        `);
      await Promise.all([
        bumpCacheVersion("sa-campaigns"),
        bumpCacheVersion("sa-ads-campaigns"),
        bumpCacheVersion("sa-ads"),
      ]);
      res.json({ message: "Campaign updated successfully" });
    } catch (err) {
      if (err.number === 2627 || err.number === 2601) {
        return res.status(400).json({ error: "Campaign code already exists" });
      }
      console.error("[sa-campaigns] PUT error:", err.message);
      res.status(500).json({ error: "Internal server error" });
    }
  },
);

// PUT /:id/status — pause or resume, and nothing else
router.put("/:id/status", requirePageRight("sa-campaigns", "edit"), async (req, res) => {
  const id = parseId(req.params.id);
  const status = req.body?.Status;
  if (id === null || !["Active", "Paused"].includes(status)) return res.status(400).json({ error: "Choose Active or Paused" });
  try {
    const r = await getPool().request().input("id", sql.Int, id).input("st", sql.NVarChar(20), status).input("ub", sql.Int, req.user?.userId || null)
      .query("UPDATE dbo.SaCampaign SET Status = @st, UpdatedBy = @ub, UpdatedAt = SYSDATETIME() WHERE Id = @id AND IsActive = 1 AND Status IN ('Active', 'Paused')");
    if (!r.rowsAffected[0]) return res.status(409).json({ error: "This campaign is finished. Use Edit to change its status." });
    await Promise.all([bumpCacheVersion("sa-campaigns"), bumpCacheVersion("sa-ads-campaigns"), bumpCacheVersion("sa-ads")]);
    res.json({ success: true });
  } catch (err) {
    console.error("[sa-campaigns] PUT status error:", err.message);
    res.status(500).json({ error: "Couldn't change the campaign." });
  }
});

// DELETE /:id
router.delete(
  "/:id",
  requirePageRight("sa-campaigns", "delete"),
  async (req, res) => {
    const id = parseInt(req.params.id, 10);
    if (!Number.isFinite(id) || id <= 0) {
      return res.status(400).json({ error: "Invalid id" });
    }

    try {
      const pool = getPool();

      const existing = await pool
        .request()
        .input("Id", sql.Int, id)
        .query("SELECT Name FROM dbo.SaCampaign WHERE Id = @Id");

      if (!existing.recordset.length) {
        return res.status(404).json({ error: "Campaign not found" });
      }

      const { Name } = existing.recordset[0];

      // Check for linked ads and deactivate atomically to avoid TOCTOU.
      const result = await pool.request().input("Id", sql.Int, id).query(`
        IF EXISTS (SELECT 1 FROM dbo.SaAd WHERE CampaignId = @Id AND IsActive = 1)
          SELECT 'linked' AS outcome;
        ELSE BEGIN
          UPDATE dbo.SaCampaign SET IsActive = 0, UpdatedAt = SYSDATETIME() WHERE Id = @Id;
          SELECT 'deleted' AS outcome;
        END
      `);

      if (result.recordset[0]?.outcome === "linked") {
        return res.status(400).json({ error: "Cannot delete - one or more ads reference this campaign" });
      }

      await Promise.all([
        bumpCacheVersion("sa-campaigns"),
        bumpCacheVersion("sa-ads-campaigns"),
        bumpCacheVersion("sa-ads"),
      ]);
      res.json({ message: `Campaign "${Name}" deleted successfully` });
    } catch (err) {
      console.error("[sa-campaigns] DELETE error:", err.message);
      res.status(500).json({ error: "Failed to delete campaign" });
    }
  },
);

module.exports = Object.assign(router, { campaignFigures, campaignAdvice });
