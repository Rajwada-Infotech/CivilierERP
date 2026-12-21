/**
 * Per-ad-set lead address: POST /api/public/ad-set-leads/:token. Every Sales Automation ad set has its
 * own secret token, so a lead that arrives on that address belongs to that ad set (and its campaign
 * and platform) with no guessing. Two kinds of delivery are understood:
 *
 *  1. A plain lead — JSON or form fields, as sent by Meta's CRM connectors, Zapier, Make, Pabbly …
 *     full_name / name, phone_number / phone / mobile, email, and optionally campaign_id, adset_id,
 *     ad_id, form_id, lead_id, created_time (or Meta's field_data array). Anything else
 *     (city, budget …) is kept on the lead's remarks.
 *  2. Meta's own Page "leadgen" webhook (entry[].changes[].value.leadgen_id): signed with the app
 *     secret of the connection the ad set's platform uses; the lead is read from the Graph API.
 *
 * Whatever arrives is created through the same path as every other lead (saLeadCreate.js): same
 * checks, same duplicate-mobile rule, same welcome message.
 */
const crypto = require("crypto");
const { sql } = require("../db");
const { parseSettings, applyConnection } = require("./integrationConnections");
const { metaUrl, requestJson, normalizeMetaLead } = require("./saAdPlatformService");
const { createLead } = require("./saLeadCreate");
const { loadConnection, signatureValid } = require("./metaLeadWebhook");

const LEAD_FIELDS = "id,created_time,ad_id,ad_name,adset_id,adset_name,campaign_id,campaign_name,form_id,field_data";

/** 64 hex characters of randomness — the whole secret of an ad set's address. */
const newToken = () => crypto.randomBytes(32).toString("hex");
const TOKEN_RE = /^[a-f0-9]{64}$/;

/** The live ad set behind a token, with its campaign's platform. Null for anything else. */
async function findAdSet(pool, token) {
  if (!TOKEN_RE.test(String(token || ""))) return null;
  const r = await pool.request().input("t", sql.NVarChar(64), token).query(`
    SELECT s.Id, s.Name, s.CampaignId, s.ExternalCampaignId, s.ExternalAdSetId, c.PlatformId, p.ApiConfigId
    FROM dbo.SaAdSet s
    JOIN dbo.SaCampaign c ON c.Id = s.CampaignId
    LEFT JOIN dbo.SaSocialMediaPlatform p ON p.Id = c.PlatformId
    WHERE s.WebhookToken = @t AND s.IsActive = 1 AND s.Status = 'Active'
  `);
  return r.recordset[0] || null;
}

const text = (v) => (v == null ? "" : String(v).trim());
const pick = (o, keys) => {
  for (const k of keys) if (text(o[k])) return text(o[k]);
  return "";
};

/** Keys read into the lead's own fields; everything else goes to the remarks. */
const KNOWN = new Set([
  "full_name", "name", "customer_name", "first_name", "last_name",
  "phone_number", "phone", "mobile", "mobile_number", "contact_number", "email", "email_address",
  "campaign_id", "campaign_name", "adset_id", "ad_set_id", "adset_name", "ad_set_name", "ad_id", "ad_name",
  "form_id", "form_name", "lead_id", "leadgen_id", "id", "created_time", "field_data", "platform", "is_organic",
]);

/** A plain delivery (flat fields, or Meta's field_data) as a lead, without the source mapping. */
function normalizePlain(body) {
  if (Array.isArray(body.field_data)) {
    const base = normalizeMetaLead({ ...body, id: pick(body, ["lead_id", "leadgen_id", "id"]) || undefined });
    const extras = body.field_data
      .filter((f) => !/^(full_name|name|first_name|last_name|phone_number|phone|mobile|email)$/i.test(f.name || ""))
      .map((f) => `${String(f.name).replace(/_/g, " ")}: ${Array.isArray(f.values) ? f.values.join(", ") : f.values}`);
    return { ...base, CustomerRemarks: extras.length ? extras.join("; ").slice(0, 1000) : null };
  }
  const first = pick(body, ["first_name"]);
  const last = pick(body, ["last_name"]);
  const extras = Object.entries(body)
    .filter(([k, v]) => !KNOWN.has(k) && v != null && typeof v !== "object" && text(v))
    .map(([k, v]) => `${k.replace(/_/g, " ")}: ${text(v)}`);
  return {
    ExternalLeadId: pick(body, ["lead_id", "leadgen_id", "id"]) || null,
    CustomerName: pick(body, ["full_name", "name", "customer_name"]) || [first, last].filter(Boolean).join(" ") || null,
    Mobile: pick(body, ["phone_number", "phone", "mobile", "mobile_number", "contact_number"]) || null,
    Email: pick(body, ["email", "email_address"]) || null,
    LeadFormName: pick(body, ["form_name", "form_id"]) || null,
    SourceCampaignName: pick(body, ["campaign_name"]) || null,
    SourceAdName: pick(body, ["ad_name"]) || null,
    ExternalCampaignId: pick(body, ["campaign_id"]) || null,
    ExternalAdSetId: pick(body, ["adset_id", "ad_set_id"]) || null,
    ExternalAdId: pick(body, ["ad_id"]) || null,
    CapturedAt: pick(body, ["created_time"]) || new Date().toISOString(),
    CustomerRemarks: extras.length ? extras.join("; ").slice(0, 1000) : null,
    SourcePayload: body,
  };
}

/** The ERP ad this lead's Meta ad id points at, when it sits in the same campaign as the ad set. */
async function adFor(pool, externalAdId, campaignId) {
  if (!externalAdId) return null;
  const r = await pool.request()
    .input("ext", sql.NVarChar(200), String(externalAdId))
    .input("cid", sql.Int, campaignId)
    .query("SELECT TOP 1 Id FROM dbo.SaAd WHERE ExternalAdId = @ext AND CampaignId = @cid AND IsActive = 1");
  return r.recordset[0]?.Id || null;
}

/** Creates one lead on this ad set. Resolves { status: "added" | "repeat" | "rejected", id?, message? }. */
async function addLead(pool, adSet, lead) {
  const adId = await adFor(pool, lead.ExternalAdId, adSet.CampaignId);
  const r = await createLead(pool, {
    ...lead,
    PlatformId: adSet.PlatformId,
    CampaignId: adSet.CampaignId,
    AdSetId: adSet.Id,
    AdId: adId,
    ExternalCampaignId: lead.ExternalCampaignId || adSet.ExternalCampaignId || null,
    ExternalAdSetId: lead.ExternalAdSetId || adSet.ExternalAdSetId || null,
    SourceType: "Ad",
  }, null, { repeatVia: "a Facebook lead form" });
  if (r.noted) return { status: "repeat", id: r.existingLeadId };
  if (r.error) return { status: "rejected", message: r.error };
  await pool.request().input("id", sql.Int, adSet.Id).query("UPDATE dbo.SaAdSet SET LastLeadAt = SYSDATETIME() WHERE Id = @id");
  return { status: "added", id: r.id };
}

/** A plain delivery. Resolves the outcome to answer with. */
async function receivePlain(pool, adSet, body) {
  const lead = normalizePlain(body || {});
  if (!lead.Mobile) return { http: 400, body: { ok: false, error: "No phone number in the lead (send phone_number, phone or mobile)." } };
  const r = await addLead(pool, adSet, lead);
  if (r.status === "rejected") return { http: 422, body: { ok: false, error: r.message } };
  return { http: 200, body: { ok: true, duplicate: r.status === "repeat", leadId: r.id } };
}

/** Verifies a Meta delivery for this ad set (its connection's app secret) — true when it is genuinely Meta's. */
async function metaDeliveryValid(pool, adSet, rawBody, signature) {
  if (!adSet.ApiConfigId) return false;
  const row = await loadConnection(pool, adSet.ApiConfigId);
  return !!row && signatureValid(parseSettings(row.ConnSettingsJson).appSecret, rawBody, signature);
}

/** Reads each leadgen from the Graph API and adds it to the ad set. Errors are logged, not thrown (Meta was already answered). */
async function processMeta(pool, adSet, body) {
  const changes = (body?.entry || []).flatMap((e) => (e.changes || []).filter((c) => c.field === "leadgen").map((c) => c.value || {}));
  const row = await loadConnection(pool, adSet.ApiConfigId);
  if (!row) return;
  const conn = await applyConnection(pool, { ...row });
  for (const change of changes) {
    const leadgenId = String(change.leadgen_id ?? "");
    if (!/^\d{1,30}$/.test(leadgenId)) continue; // a Meta lead id is digits only; never put anything else in a Graph URL
    try {
      const lead = await requestJson(metaUrl(encodeURIComponent(leadgenId), { access_token: conn.AccessToken, fields: LEAD_FIELDS }));
      const r = await addLead(pool, adSet, normalizeMetaLead(lead));
      if (r.status === "rejected") console.error(`[ad-set-leads] ad set ${adSet.Id} lead ${leadgenId}: ${r.message}`);
    } catch (err) {
      console.error(`[ad-set-leads] ad set ${adSet.Id} lead ${leadgenId}: ${err.message}`);
    }
  }
}

module.exports = { newToken, findAdSet, receivePlain, metaDeliveryValid, processMeta, TOKEN_RE };
