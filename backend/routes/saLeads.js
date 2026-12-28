const express = require("express");
const { parseId } = require("../middleware/validateRequest");
const router = express.Router();
const apiRateLimit = require("../middleware/apiRateLimit");
router.use(apiRateLimit);
const { getPool, sql } = require("../db");
const authMiddleware = require("../middleware/auth");
const { requirePageRight, requireAnyPageRight } = require("../middleware/requirePageRight");
const { convertLead } = require("../services/saHandoff");
const { applyLeadScope, applyHelperScope, actorId, isSaAdmin, withOwner } = require("../services/saAccess");
const { alertAssigned } = require("../services/saMessaging");
const { createLead } = require("../services/saLeadCreate");
const { normalizeMobile, normalizeEmail, budgetError, columnSetter } = require("../validation/saLeadValidation");

// Lead details a person can empty on the form: sent blank, they are cleared. Not sent at all, they are kept.
const CLEARABLE = ["AltMobile", "Email", "CustomerRemarks", "Classification", "BudgetMin", "BudgetMax", "PropertyType", "BhkPreference", "PreferredLocation", "PurchaseTimeline"];

router.use(authMiddleware);

const { validateSourceChain } = require("../services/sourceChain");

const { STATUS_TRANSITIONS, CLOSED_LEAD_STATUSES, followupActivitySql, readyForCrmSql } = require("../constants/saStatuses");

// A lead as every screen shows it. (The raw ad payload stays in the table: nothing displays it.)
const LEAD_SELECT = `
  SELECT
    l.Id, l.LeadUid, l.CustomerName, l.Mobile, l.AltMobile, l.Email,
    l.DateGenerated, l.Status, l.Classification, l.CustomerRemarks,
    l.AssignedTeamLeadId, l.AssignedSalespersonId,
    l.FollowupCustomerId, l.BookingId, l.CrmApplicationId, l.CrmBookingId, l.IsActive, l.CreatedAt,
    l.PlatformId, l.CampaignId, l.AdId, l.AdSetId,
    l.ExternalCampaignId, l.ExternalAdSetId, l.ExternalAdId,
    l.ExternalLeadId, l.LeadFormName, l.SourceCampaignName, l.SourceAdName,
    l.SourcePlacement, l.LeadCaptureUrl, l.UtmSource, l.UtmMedium,
    l.UtmCampaign, l.UtmContent, l.UtmTerm, l.CapturedAt,
    -- CRM preference fields
    l.SourceType, l.ChannelPartnerId, l.BudgetMin, l.BudgetMax,
    l.PropertyType, l.BhkPreference, l.PreferredLocation, l.PurchaseTimeline,
    l.LastActivityAt,
    CASE WHEN ${readyForCrmSql("l.")} THEN 1 ELSE 0 END AS ReadyForCrm,
    cp.Name AS ChannelPartnerName,
    p.Name AS PlatformName,
    c.Name AS CampaignName,
    a.Name AS AdName,
    ads.Name AS AdSetName,
    tl.name AS TeamLeadName,
    sp.name AS SalespersonName,
    -- Computed lead score (0–100)
    (
      CASE l.Classification WHEN 'Hot' THEN 30 WHEN 'Warm' THEN 20 WHEN 'Cold' THEN 5 ELSE 0 END +
      CASE l.Status
        WHEN 'VisitScheduled' THEN 20 WHEN 'Visited' THEN 20 WHEN 'Converted' THEN 20
        WHEN 'FollowUp' THEN 20 WHEN 'Booking' THEN 30
        WHEN 'Contacted' THEN 10 WHEN 'Assigned' THEN 5 ELSE 0 END +
      CASE WHEN l.PurchaseTimeline IN ('Immediate','3Months') THEN 15 ELSE 0 END +
      CASE WHEN l.BudgetMax IS NOT NULL THEN 10 ELSE 0 END +
      CASE WHEN l.LastActivityAt >= DATEADD(DAY, -7, SYSDATETIME()) THEN 15 ELSE 0 END
    ) AS LeadScore
  FROM dbo.SaLead l
  LEFT JOIN dbo.SaSocialMediaPlatform p  ON l.PlatformId      = p.Id
  LEFT JOIN dbo.SaCampaign c             ON l.CampaignId      = c.Id
  LEFT JOIN dbo.SaAd a                   ON l.AdId            = a.Id
  LEFT JOIN dbo.SaAdSet ads              ON l.AdSetId         = ads.Id
  LEFT JOIN dbo.Users tl                 ON l.AssignedTeamLeadId   = tl.id
  LEFT JOIN dbo.Users sp                 ON l.AssignedSalespersonId = sp.id
  LEFT JOIN dbo.SaChannelPartner cp      ON l.ChannelPartnerId = cp.Id
`;

// GET / — list all leads (row-level scoped). Empty fields are left out of each row: with thousands of leads they
// were most of what was sent.
router.get("/", requirePageRight("sa-leads", "view"), async (req, res) => {
  try {
    const pool = getPool();
    const req0 = pool.request();
    const scope = applyLeadScope(req0, req, "l");
    const conds = [scope];
    if (req.query.status) { req0.input("st", sql.NVarChar(30), req.query.status); conds.push("l.Status = @st"); }
    const where = conds.join(" AND ");
    const result = await req0.query(`
      ${LEAD_SELECT}
      WHERE l.IsActive = 1 AND ${where}
      ORDER BY l.CreatedAt DESC
    `);
    res.json(result.recordset.map((l) => Object.fromEntries(Object.entries(l).filter(([, v]) => v !== null && v !== ""))));
  } catch (e) {
    console.error("[sa-leads] GET error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// GET /users — dropdown for assigning leads (SA roles only). CRM Bookings' "Assigned To", Welcome Calls' "Called by"
// and Handover's "Key handed by" read it too, so a CRM user without Sales Automation's right still gets the list.
router.get("/users", requireAnyPageRight(["sa-leads", "crm-bookings", "crm-welcome-calls", "crm-handover", "crm-service-tickets"], "view"), async (req, res) => {
  try {
    const pool = getPool();
    const r = await pool.request().query(`
      SELECT u.id AS Id, u.name AS Name, ro.RName AS role
      FROM dbo.Users u
      JOIN dbo.Role ro ON ro.RId = u.RoleId
      WHERE u.discontinue = 0
        AND ro.RName IN ('super_admin','admin','dba','marketing_head','sales_team_lead','sales_person')
      ORDER BY u.name
    `);
    res.json(r.recordset);
  } catch (e) {
    console.error("[sa-leads] GET /users error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// POST / — create lead
// Manual entry (this endpoint) previously had no dedup check at all — only
// the ad-platform import path (saAds.js POST /:id/import-leads) checked for
// existing leads, and even that was scoped per-ad so the same phone number
// still created a new row per different ad/campaign. A phone number is
// meant to be the effective key against duplicates system-wide, so this
// checks across ALL active leads regardless of source, and points the
// caller at the existing lead instead of silently creating a twin record.
router.post("/", requirePageRight("sa-leads", "create"), async (req, res) => {
  try {
    const pool = getPool();
    const r = await createLead(pool, await withOwner(pool, req, req.body), actorId(req));
    if (r.error) return res.status(r.status).json({ error: r.error, ...(r.existingLeadId ? { existingLeadId: r.existingLeadId } : {}) });
    res.status(201).json({ success: true, LeadUid: r.uid });
  } catch (e) {
    console.error("[sa-leads] POST error:", e.message);
    res.status(500).json({ error: e.message });
  }
});


// PUT /:id — update lead (with audit trail + notifications)
router.put("/:id", requirePageRight("sa-leads", "edit"), async (req, res) => {
  try {
    const pool = getPool();
    const b = { ...req.body };
    const leadId = parseId(req.params.id);
    if (leadId === null) return res.status(400).json({ error: "Invalid id" });
    const actor = actorId(req);

    // Fetch current state for transition validation + audit comparison
    const currentResult = await pool.request()
      .input("id", sql.Int, leadId)
      .query(`
        SELECT LeadUid, Status, Classification, CustomerName, Mobile, AltMobile, Email, DateGenerated,
               AssignedTeamLeadId, AssignedSalespersonId, CustomerRemarks,
               SourceType, ChannelPartnerId, BudgetMin, BudgetMax, PropertyType,
               BhkPreference, PreferredLocation, PurchaseTimeline,
               PlatformId, CampaignId, AdId, ExternalLeadId, LeadFormName,
               SourceCampaignName, SourceAdName, SourcePlacement, LeadCaptureUrl,
               UtmSource, UtmMedium, UtmCampaign, UtmContent, UtmTerm, CapturedAt
        FROM dbo.SaLead WHERE Id = @id AND IsActive = 1
      `);
    if (!currentResult.recordset.length) {
      return res.status(404).json({ error: "Lead not found" });
    }
    const old = currentResult.recordset[0];

    // Scope check — non-admins can only edit leads within their own scope
    if (!isSaAdmin(req)) {
      const scopeReq = pool.request();
      const scope = applyLeadScope(scopeReq, req, "l");
      const scopeCheck = await scopeReq.input("lid", sql.Int, leadId)
        .query(`SELECT 1 AS ok FROM dbo.SaLead l WHERE l.Id = @lid AND l.IsActive = 1 AND ${scope}`);
      if (!scopeCheck.recordset.length) return res.status(403).json({ error: "This lead is not in your team's leads, so you can't open it. Ask the marketing head if it should be transferred to you." });
    }

    // Kept the way a new lead's are, so "+91 98765 43210" is still found as the same number below.
    // An old value that wouldn't pass today may stay; a new one has to.
    for (const [key, check] of [["Mobile", normalizeMobile], ["AltMobile", (v) => normalizeMobile(v, "Other Mobile")], ["Email", normalizeEmail]]) {
      const r = check(b[key]);
      if (r.error && String(b[key]) !== String(old[key] ?? "")) return res.status(400).json({ error: r.error });
      b[key] = r.value || b[key];
    }
    const budgetOf = (key) => (b[key] === undefined ? old[key] : b[key]);
    const badBudget = budgetError(budgetOf("BudgetMin"), budgetOf("BudgetMax"));
    if (badBudget && ["BudgetMin", "BudgetMax"].some((k) => Number(budgetOf(k)) !== Number(old[k]))) return res.status(400).json({ error: badBudget });
    // Given an owner, a New lead is no longer waiting to be given out.
    if (old.Status === "New" && (b.Status || "New") === "New" && (b.AssignedTeamLeadId || b.AssignedSalespersonId)) b.Status = "Assigned";
    const { cleared, set } = columnSetter(b, CLEARABLE);

    // Validate status transition
    if (b.Status && b.Status !== old.Status) {
      const allowed = STATUS_TRANSITIONS[old.Status] || [];
      if (!allowed.includes(b.Status)) {
        return res.status(400).json({ error: `Cannot transition lead from '${old.Status}' to '${b.Status}'` });
      }
    }

    const sourceError = await validateSourceChain(pool, {
      PlatformId: b.PlatformId,
      CampaignId: b.CampaignId,
      AdId: b.AdId,
    });
    if (sourceError) return res.status(400).json({ error: sourceError });

    // Same dedup POST / already does — this route never had it, so editing
    // a lead's Mobile to match another active lead's number went through
    // silently with no 409, unlike creating a lead with that same number.
    if (b.Mobile && b.Mobile !== old.Mobile) {
      const dup = await pool.request().input("mob", sql.NVarChar(20), b.Mobile).input("id", sql.Int, leadId)
        .query("SELECT TOP 1 Id, LeadUid, CustomerName, Status FROM dbo.SaLead WHERE Mobile = @mob AND IsActive = 1 AND Id <> @id ORDER BY CreatedAt DESC");
      if (dup.recordset.length) {
        return res.status(409).json({
          error: `A lead with this mobile number already exists: ${dup.recordset[0].LeadUid} (${dup.recordset[0].CustomerName || "no name"}, ${dup.recordset[0].Status})`,
          existingLeadId: dup.recordset[0].Id,
        });
      }
    }

    // Effective values actually being written — @x falls back to the
    // existing column via ISNULL below whenever the caller omits a field,
    // instead of the old behavior of writing a bare NULL over it. The audit
    // trail below compares against these same effective values (not the
    // raw request body), so a partial PUT no longer logs a false "changed
    // to blank" for every field it didn't touch.
    await pool.request()
      .input("id",  sql.Int,           leadId)
      .input("cn",  sql.NVarChar(200), b.CustomerName || null)
      .input("mob", sql.NVarChar(20),  b.Mobile || null)
      .input("alt", sql.NVarChar(20),  b.AltMobile || null)
      .input("em",  sql.NVarChar(200), b.Email || null)
      .input("pid", sql.Int,           b.PlatformId || null)
      .input("cid", sql.Int,           b.CampaignId || null)
      .input("aid", sql.Int,           b.AdId || null)
      .input("dg",  sql.Date,          b.DateGenerated || null)
      .input("rem", sql.NVarChar(sql.MAX), b.CustomerRemarks || null)
      .input("st",  sql.NVarChar(30),  b.Status !== undefined ? b.Status : old.Status)
      .input("cl",  sql.NVarChar(30),  b.Classification || null)
      .input("tl",  sql.Int,           b.AssignedTeamLeadId || null)
      .input("sp",  sql.Int,           b.AssignedSalespersonId || null)
      .input("srcType", sql.NVarChar(30), b.SourceType || null)
      .input("cpid", sql.Int, b.ChannelPartnerId || null)
      .input("bmin", sql.Decimal(18, 2), b.BudgetMin != null && b.BudgetMin !== "" ? parseFloat(b.BudgetMin) : null)
      .input("bmax", sql.Decimal(18, 2), b.BudgetMax != null && b.BudgetMax !== "" ? parseFloat(b.BudgetMax) : null)
      .input("ptype", sql.NVarChar(50), b.PropertyType || null)
      .input("bhk", sql.NVarChar(30), b.BhkPreference || null)
      .input("loc", sql.NVarChar(200), b.PreferredLocation || null)
      .input("timeline", sql.NVarChar(30), b.PurchaseTimeline || null)
      .input("externalLeadId", sql.NVarChar(200), b.ExternalLeadId || null)
      .input("leadFormName", sql.NVarChar(200), b.LeadFormName || null)
      .input("sourceCampaignName", sql.NVarChar(200), b.SourceCampaignName || null)
      .input("sourceAdName", sql.NVarChar(200), b.SourceAdName || null)
      .input("sourcePlacement", sql.NVarChar(200), b.SourcePlacement || null)
      .input("leadCaptureUrl", sql.NVarChar(2000), b.LeadCaptureUrl || null)
      .input("utmSource", sql.NVarChar(100), b.UtmSource || null)
      .input("utmMedium", sql.NVarChar(100), b.UtmMedium || null)
      .input("utmCampaign", sql.NVarChar(200), b.UtmCampaign || null)
      .input("utmContent", sql.NVarChar(200), b.UtmContent || null)
      .input("utmTerm", sql.NVarChar(200), b.UtmTerm || null)
      .input("capturedAt", sql.DateTime2(3), b.CapturedAt || null)
      .input("ub",  sql.Int,           actor)
      .query(`
        UPDATE dbo.SaLead SET
          CustomerName = ISNULL(@cn, CustomerName), Mobile = ISNULL(@mob, Mobile),
          ${set("AltMobile", "@alt")}, ${set("Email", "@em")},
          PlatformId = ISNULL(@pid, PlatformId), CampaignId = ISNULL(@cid, CampaignId), AdId = ISNULL(@aid, AdId),
          DateGenerated = ISNULL(@dg, DateGenerated),
          ${set("CustomerRemarks", "@rem")}, Status = @st, ${set("Classification", "@cl")},
          AssignedTeamLeadId = ISNULL(@tl, AssignedTeamLeadId), AssignedSalespersonId = ISNULL(@sp, AssignedSalespersonId),
          SourceType = ISNULL(@srcType, SourceType), ChannelPartnerId = ISNULL(@cpid, ChannelPartnerId),
          ${set("BudgetMin", "@bmin")}, ${set("BudgetMax", "@bmax")}, ${set("PropertyType", "@ptype")},
          ${set("BhkPreference", "@bhk")}, ${set("PreferredLocation", "@loc")},
          ${set("PurchaseTimeline", "@timeline")},
          ExternalLeadId = ISNULL(@externalLeadId, ExternalLeadId), LeadFormName = ISNULL(@leadFormName, LeadFormName),
          SourceCampaignName = ISNULL(@sourceCampaignName, SourceCampaignName), SourceAdName = ISNULL(@sourceAdName, SourceAdName),
          SourcePlacement = ISNULL(@sourcePlacement, SourcePlacement), LeadCaptureUrl = ISNULL(@leadCaptureUrl, LeadCaptureUrl),
          UtmSource = ISNULL(@utmSource, UtmSource), UtmMedium = ISNULL(@utmMedium, UtmMedium), UtmCampaign = ISNULL(@utmCampaign, UtmCampaign),
          UtmContent = ISNULL(@utmContent, UtmContent), UtmTerm = ISNULL(@utmTerm, UtmTerm), CapturedAt = ISNULL(@capturedAt, CapturedAt),
          UpdatedBy = @ub, UpdatedAt = SYSDATETIME()
        WHERE Id = @id
      `);

    // Audit: compare old vs the EFFECTIVE new value (falls back to old when
    // the caller omitted the field) — not the raw request body, which is
    // what previously logged a false "changed to blank" for every field a
    // partial PUT didn't include.
    const eff = (key) => (cleared.has(key) ? null : b[key] !== undefined && b[key] !== null && b[key] !== "" ? b[key] : old[key]);
    const auditFields = [
      { field: "Status",               oldVal: old.Status,               newVal: b.Status !== undefined ? b.Status : old.Status },
      { field: "Classification",       oldVal: old.Classification,       newVal: eff("Classification") },
      { field: "AssignedTeamLeadId",   oldVal: old.AssignedTeamLeadId,   newVal: eff("AssignedTeamLeadId") },
      { field: "AssignedSalespersonId",oldVal: old.AssignedSalespersonId,newVal: eff("AssignedSalespersonId") },
      { field: "CustomerRemarks",      oldVal: old.CustomerRemarks,      newVal: eff("CustomerRemarks") },
      { field: "SourceType",           oldVal: old.SourceType,           newVal: eff("SourceType") },
      { field: "ChannelPartnerId",     oldVal: old.ChannelPartnerId,     newVal: eff("ChannelPartnerId") },
      { field: "BudgetMin",            oldVal: old.BudgetMin,            newVal: eff("BudgetMin") },
      { field: "BudgetMax",            oldVal: old.BudgetMax,            newVal: eff("BudgetMax") },
      { field: "PropertyType",         oldVal: old.PropertyType,         newVal: eff("PropertyType") },
      { field: "BhkPreference",        oldVal: old.BhkPreference,        newVal: eff("BhkPreference") },
      { field: "PreferredLocation",    oldVal: old.PreferredLocation,    newVal: eff("PreferredLocation") },
      { field: "PurchaseTimeline",     oldVal: old.PurchaseTimeline,     newVal: eff("PurchaseTimeline") },
      { field: "PlatformId",           oldVal: old.PlatformId,           newVal: eff("PlatformId") },
      { field: "CampaignId",           oldVal: old.CampaignId,           newVal: eff("CampaignId") },
      { field: "AdId",                 oldVal: old.AdId,                 newVal: eff("AdId") },
      { field: "ExternalLeadId",       oldVal: old.ExternalLeadId,       newVal: eff("ExternalLeadId") },
      { field: "LeadFormName",         oldVal: old.LeadFormName,         newVal: eff("LeadFormName") },
      { field: "SourceCampaignName",   oldVal: old.SourceCampaignName,   newVal: eff("SourceCampaignName") },
      { field: "SourceAdName",         oldVal: old.SourceAdName,         newVal: eff("SourceAdName") },
      { field: "SourcePlacement",      oldVal: old.SourcePlacement,      newVal: eff("SourcePlacement") },
      { field: "LeadCaptureUrl",       oldVal: old.LeadCaptureUrl,       newVal: eff("LeadCaptureUrl") },
      { field: "UtmSource",            oldVal: old.UtmSource,            newVal: eff("UtmSource") },
      { field: "UtmMedium",            oldVal: old.UtmMedium,            newVal: eff("UtmMedium") },
      { field: "UtmCampaign",          oldVal: old.UtmCampaign,          newVal: eff("UtmCampaign") },
      { field: "UtmContent",           oldVal: old.UtmContent,           newVal: eff("UtmContent") },
      { field: "UtmTerm",              oldVal: old.UtmTerm,              newVal: eff("UtmTerm") },
      { field: "CapturedAt",           oldVal: old.CapturedAt,           newVal: eff("CapturedAt") },
    ];
    for (const af of auditFields) {
      const o = af.oldVal == null ? "" : String(af.oldVal);
      const n = af.newVal == null ? "" : String(af.newVal);
      if (o !== n) {
        await pool.request()
          .input("LeadId",   sql.Int,           leadId)
          .input("Field",    sql.NVarChar(50),  af.field)
          .input("OldValue", sql.NVarChar(500), o || null)
          .input("NewValue", sql.NVarChar(500), n || null)
          .input("ChangedBy",sql.Int,           actor)
          .query(`
            INSERT INTO dbo.SaLeadAudit (LeadId, Field, OldValue, NewValue, ChangedBy)
            VALUES (@LeadId, @Field, @OldValue, @NewValue, @ChangedBy)
          `);
      }
    }

    // Notify new TL when AssignedTeamLeadId changes
    const newTl = b.AssignedTeamLeadId ? parseInt(b.AssignedTeamLeadId) : null;
    if (newTl && String(newTl) !== String(old.AssignedTeamLeadId ?? "")) {
      alertAssigned(pool, leadId, newTl);
    }

    // Notify new SP when AssignedSalespersonId changes
    const newSp = b.AssignedSalespersonId ? parseInt(b.AssignedSalespersonId) : null;
    if (newSp && String(newSp) !== String(old.AssignedSalespersonId ?? "")) {
      alertAssigned(pool, leadId, newSp);
    }

    res.json({ success: true });
  } catch (e) {
    if (e.number === 2601 || e.number === 2627) return res.status(409).json({ error: "A lead with this mobile number already exists." });
    console.error("[sa-leads] PUT error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// GET /:id — one lead for its own page. CanManage: it is theirs (or their team's), not only a visit or task on it.
router.get("/:id", requirePageRight("sa-leads", "view"), async (req, res) => {
  try {
    const pool = getPool();
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const leadReq = pool.request().input("id", sql.Int, id);
    const helper = applyHelperScope(leadReq, req);
    const lead = (await leadReq.query(`${LEAD_SELECT} WHERE l.Id = @id AND l.IsActive = 1 AND ${helper}`)).recordset[0];
    if (!lead) return res.status(404).json({ error: "This lead was not found among your team's leads: it may have been deleted, or it belongs to another team." });
    const moreReq = pool.request().input("id", sql.Int, id);
    const scope = applyLeadScope(moreReq, req, "l");
    const more = (await moreReq.query(`
      SELECT CASE WHEN ${scope} THEN 1 ELSE 0 END AS Mine,
        (SELECT TOP 1 a.NextFollowupDate FROM dbo.SaLeadActivity a WHERE a.LeadId = l.Id AND ${followupActivitySql("a.")} ORDER BY a.CreatedAt DESC) AS NextFollowupDate
      FROM dbo.SaLead l WHERE l.Id = @id`)).recordset[0];
    res.json({ ...lead, CanManage: more.Mine === 1, NextFollowupDate: CLOSED_LEAD_STATUSES.includes(lead.Status) ? null : more.NextFollowupDate });
  } catch (e) {
    console.error("[sa-leads] GET /:id error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// GET /:id/history — everything that happened on a lead, newest first: calls and messages, visits, tasks, who it was
// given to, and changes. Title is what it was; Field / OldValue / NewValue only on a change.
router.get("/:id/history", requirePageRight("sa-leads", "view"), async (req, res) => {
  try {
    const pool = getPool();
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const checkReq = pool.request().input("id", sql.Int, id);
    const helper = applyHelperScope(checkReq, req);
    const ok = await checkReq.query(`SELECT 1 AS ok FROM dbo.SaLead l WHERE l.Id = @id AND l.IsActive = 1 AND ${helper}`);
    if (!ok.recordset.length) return res.status(404).json({ error: "This lead was not found among your team's leads: it may have been deleted, or it belongs to another team." });
    // A change stores ids; show the names they stand for.
    const named = (value) => `CASE
      WHEN x.Field IN ('AssignedTeamLeadId', 'AssignedSalespersonId') THEN (SELECT name FROM dbo.Users WHERE id = TRY_CAST(${value} AS INT))
      WHEN x.Field = 'PlatformId' THEN (SELECT Name FROM dbo.SaSocialMediaPlatform WHERE Id = TRY_CAST(${value} AS INT))
      WHEN x.Field = 'CampaignId' THEN (SELECT Name FROM dbo.SaCampaign WHERE Id = TRY_CAST(${value} AS INT))
      WHEN x.Field = 'AdId' THEN (SELECT Name FROM dbo.SaAd WHERE Id = TRY_CAST(${value} AS INT))
      WHEN x.Field = 'ChannelPartnerId' THEN (SELECT Name FROM dbo.SaChannelPartner WHERE Id = TRY_CAST(${value} AS INT))
      ELSE ${value} END`;
    const q = (text) => pool.request().input("id", sql.Int, id).query(text).then((r) => r.recordset);
    const [activities, visits, tasks, given, changes] = await Promise.all([
      q(`SELECT 'activity' AS Kind, a.Id, a.CreatedAt AS At, u.name AS ByName, a.ActivityType AS Title, a.Outcome, a.Summary AS Detail,
           a.DurationSeconds, a.NextFollowupDate AS DueDate
         FROM dbo.SaLeadActivity a LEFT JOIN dbo.Users u ON u.id = a.CreatedBy WHERE a.LeadId = @id`),
      q(`SELECT 'visit' AS Kind, v.Id, v.CreatedAt AS At, u.name AS ByName, v.ProjectName AS Title, v.Status, v.CustomerNotes AS Detail,
           v.PreferredDate AS DueDate, v.PreferredTime AS DueTime, ex.name AS ForName
         FROM dbo.SaSiteVisit v LEFT JOIN dbo.Users u ON u.id = v.CreatedBy LEFT JOIN dbo.Users ex ON ex.id = v.ExecutiveId
         WHERE v.LeadId = @id AND v.IsActive = 1`),
      q(`SELECT 'task' AS Kind, t.Id, t.CreatedAt AS At, u.name AS ByName, t.Title, t.Status, t.Description AS Detail, t.DueDate, f.name AS ForName
         FROM dbo.SaLeadTask t LEFT JOIN dbo.Users u ON u.id = t.CreatedBy LEFT JOIN dbo.Users f ON f.id = t.AssignedTo WHERE t.LeadId = @id`),
      q(`SELECT 'given' AS Kind, d.Id, d.DistributedAt AS At, u.name AS ByName, t.name AS ForName
         FROM dbo.SaLeadDistribution d LEFT JOIN dbo.Users u ON u.id = d.DistributedBy LEFT JOIN dbo.Users t ON t.id = d.ToUserId WHERE d.LeadId = @id`),
      q(`SELECT 'change' AS Kind, x.Id, x.ChangedAt AS At, u.name AS ByName, x.Field, ${named("x.OldValue")} AS OldValue, ${named("x.NewValue")} AS NewValue
         FROM dbo.SaLeadAudit x LEFT JOIN dbo.Users u ON u.id = x.ChangedBy WHERE x.LeadId = @id`),
    ]);
    res.json([...activities, ...visits, ...tasks, ...given, ...changes].sort((a, b) => new Date(b.At) - new Date(a.At)));
  } catch (e) {
    console.error("[sa-leads] GET /:id/history error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// GET /:id/audit — audit trail for a lead
router.get("/:id/audit", requirePageRight("sa-leads", "view"), async (req, res) => {
  try {
    const pool = getPool();
    const leadId = parseId(req.params.id);
    if (leadId === null) return res.status(400).json({ error: "Invalid id" });
    // Verify caller has scope access to this lead before returning its audit trail
    if (!isSaAdmin(req)) {
      const scopeReq = pool.request();
      const scope = applyLeadScope(scopeReq, req, "l");
      const check = await scopeReq.input("lid", sql.Int, leadId)
        .query(`SELECT 1 AS ok FROM dbo.SaLead l WHERE l.Id = @lid AND l.IsActive = 1 AND ${scope}`);
      if (!check.recordset.length) return res.status(403).json({ error: "This lead is not in your team's leads, so you can't open it. Ask the marketing head if it should be transferred to you." });
    }
    const result = await pool.request()
      .input("id", sql.Int, leadId)
      .query(`
        SELECT a.Id, a.LeadId, a.Field, a.OldValue, a.NewValue,
               a.ChangedAt, u.name AS ChangedByName
        FROM dbo.SaLeadAudit a
        LEFT JOIN dbo.Users u ON u.id = a.ChangedBy
        WHERE a.LeadId = @id
        ORDER BY a.ChangedAt DESC
      `);
    res.json(result.recordset);
  } catch (e) {
    console.error("[sa-leads] GET audit error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// DELETE /:id — soft delete
// A lead/enquiry is a permanent record — editable, never deletable, even by
// admins. Route kept (rather than removed) so any existing caller gets a
// clear, explicit rejection instead of a 404.
router.delete("/:id", requirePageRight("sa-leads", "view"), async (req, res) => {
  res.status(403).json({ error: "Leads cannot be deleted — this is a permanent record. Edit its status/classification instead." });
});

// PUT /:id/convert — marks the lead Converted, putting it in the CRM Leads
// pool. Does NOT create a CrmApplication (see saHandoff.js convertLead) —
// that only happens when CRM staff explicitly pick this lead in the New
// Application flow. Route kept at the old /promote-followup path too
// (below) as a compatibility alias in case anything else still calls it.
router.put("/:id/convert", requirePageRight("sa-leads", "edit"), async (req, res) => {
  try {
    const pool = getPool();
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const scopeReq = pool.request().input("id", sql.Int, id);
    const scope = applyLeadScope(scopeReq, req, "l");
    const owned = await scopeReq.query(`SELECT Id FROM dbo.SaLead l WHERE l.Id = @id AND (${scope})`);
    if (!owned.recordset.length) return res.status(403).json({ error: "This lead is not assigned to you" });

    const result = await convertLead(pool, id, actorId(req));
    if (result.alreadyConverted) return res.json({ message: "Already converted" });
    res.json({ success: true, message: "Lead converted — now available in the CRM Leads pool" });
  } catch (e) {
    console.error("[sa-leads] convert error:", e.message);
    res.status(e.status || 500).json({ error: e.message });
  }
});
router.post("/:id/promote-followup", requirePageRight("sa-leads", "edit"), async (req, res) => {
  try {
    const pool = getPool();
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const scopeReq = pool.request().input("id", sql.Int, id);
    const scope = applyLeadScope(scopeReq, req, "l");
    const owned = await scopeReq.query(`SELECT Id FROM dbo.SaLead l WHERE l.Id = @id AND (${scope})`);
    if (!owned.recordset.length) return res.status(403).json({ error: "This lead is not assigned to you" });

    const result = await convertLead(pool, id, actorId(req));
    if (result.alreadyConverted) return res.json({ message: "Already converted" });
    res.json({ success: true, message: "Lead converted — now available in the CRM Leads pool" });
  } catch (e) {
    console.error("[sa-leads] convert error:", e.message);
    res.status(e.status || 500).json({ error: e.message });
  }
});

module.exports = router;
