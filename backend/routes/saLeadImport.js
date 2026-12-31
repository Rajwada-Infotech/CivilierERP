/**
 * Bulk lead import — a lead export from Meta, Google, a portal or any sheet, uploaded on
 * Sales Automation → Leads. The page reads the file and sends its headings and rows here;
 * matching headings to lead fields, cleaning values and every check happen here, through
 * the same create path as a lead typed in by hand (saLeadCreate.js).
 *
 *  GET  /fields   — the fields a column can fill, and the batch size
 *  POST /mapping  — { headings, fresh } → how they match: remembered from last time (unless fresh), else recognised by name
 *  POST /run      — { headings, mapping, rows, rowNos, source, existing, sendWelcome, distributeNow, fileName, dryRun, remember }
 *                   → a result per row. A dry run also returns each row as it was read (data), so the page can show
 *                   and correct it; the import sends those rows back under the field names, and remember
 *                   ({ headings, mapping }) carries the file's own columns.
 *
 * A mobile that is already a lead isn't added again. On the real import, existing says what happens to that lead:
 * "note" (default) — an "enquired again" note with a follow-up due today; "fill" — its blank details are filled in;
 * "skip" — nothing. distributeNow hands the new leads to team
 * leads by the standing distribution rules straight away.
 */
const express = require("express");
const crypto = require("crypto");
const router = express.Router();
const apiRateLimit = require("../middleware/apiRateLimit");
router.use(apiRateLimit);
const { getPool, sql } = require("../db");
const authMiddleware = require("../middleware/auth");
const { requirePageRight, hasAnyPageAction, deniedBody } = require("../middleware/requirePageRight");
const { actorId, applyLeadScope, withOwner } = require("../services/saAccess");
const { createLead } = require("../services/saLeadCreate");
const { cleanMobile, cleanDate, cleanAmount, splitPhones } = require("../services/crmCustomerImport");
const { CLOSED_LEAD_STATUSES } = require("../constants/saStatuses");
const { IMPORT_FIELDS, JOINED_KEYS, FILLABLE_KEYS, IMPORT_BATCH, REMARKS_COLUMN, BOOKKEEPING_HEADINGS, headingKey, headingsOf } = require("../constants/saLeadImport");
const { autoDistribute } = require("../services/saDistributionEngine");
const { alertAssignedMany } = require("../services/saMessaging");

router.use(authMiddleware);

const FIELD_KEYS = new Set(IMPORT_FIELDS.map((f) => f.key));
// The source picked for the whole file — the only lead fields not taken from the columns.
const SOURCE_KEYS = ["SourceType", "PlatformId", "CampaignId", "AdId", "ChannelPartnerId"];

const headingsHash = (headings) =>
  crypto.createHash("sha256").update([...new Set(headings.map(headingKey))].sort().join("|")).digest("hex");

const BOOKKEEPING = new Set(BOOKKEEPING_HEADINGS.map(headingKey));

/**
 * Recognises each heading by name; a field is given to the first heading that matches it.
 * Anything else goes to remarks, except the source's own bookkeeping columns.
 */
function autoMapping(headings) {
  const taken = new Set();
  const mapping = {};
  for (const h of headings) {
    const k = headingKey(h);
    const field = IMPORT_FIELDS.find((f) => !taken.has(f.key) && headingsOf(f).some((x) => headingKey(x) === k));
    if (field) {
      mapping[h] = field.key;
      taken.add(field.key);
    } else if (!BOOKKEEPING.has(k)) {
      mapping[h] = REMARKS_COLUMN.key;
    }
  }
  return mapping;
}

/**
 * When an enquiry came in: an ISO time as platforms export it, or a date written day first as in India
 * ("05/08/2026" is 5 August), with or without a time. → { at, day } (day in India) or null when it can't be read.
 */
function receivedOn(raw) {
  let at = null;
  if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(raw)) {
    const zoned = /(Z|[+-]\d{2}:?\d{2})$/i.test(raw);
    at = new Date(zoned ? raw : `${raw.replace(" ", "T")}+05:30`);
  } else {
    const day = cleanDate(raw.replace(/[\s,T]+\d{1,2}:\d{2}.*$/, "")).value;
    if (day) at = new Date(`${day}T12:00:00+05:30`);
  }
  if (!at || Number.isNaN(at.getTime())) return null;
  return { at: at.toISOString(), day: new Date(at.getTime() + 330 * 60_000).toISOString().slice(0, 10) };
}

/** "50 lakh", "₹ 50,00,000", "50-75 lakh", "50_lakhs_-_75_lakhs", "under 1 cr", "1 cr+" → { min, max }, or null when it can't be read. */
function budgetOf(raw) {
  const amount = (s) => cleanAmount(s).value ?? null;
  const s = raw.toLowerCase().replace(/_/g, " ").replace(/\s+/g, " ").trim();
  const parts = s.split(/\s*(?:-|–|—|\bto\b)\s*/).filter(Boolean);
  if (parts.length === 2) {
    // "50-75 lakh": the unit is written once, for both.
    const unit = parts[1].match(/[a-z]+$/)?.[0];
    const min = amount(/[a-z]$/.test(parts[0]) || !unit ? parts[0] : `${parts[0]} ${unit}`);
    const max = amount(parts[1]);
    return min !== null && max !== null ? { min, max } : null;
  }
  const upTo = s.match(/^(?:under|below|less than|up ?to|max(?:imum)?|within)\s+(.+)$/);
  if (upTo) { const max = amount(upTo[1]); return max === null ? null : { max }; }
  const from = s.match(/^(?:above|over|more than|min(?:imum)?|from)\s+(.+)$/) || s.match(/^(.+?)\s*(?:\+|plus|and above|onwards)$/);
  const min = amount(from ? from[1] : s);
  return min === null ? null : { min };
}

/** One file row → { lead, warnings }. Anything that can't be read is kept in the remarks, never dropped. */
function rowToLead(headings, mapping, cells) {
  const lead = {};
  const extra = [];
  const warnings = [];
  headings.forEach((h, i) => {
    const field = mapping[h];
    const raw = String(cells?.[i] ?? "").trim();
    if (!field || !raw) return;
    if (field === REMARKS_COLUMN.key) extra.push(`${h}: ${raw}`);
    else if (FIELD_KEYS.has(field) && !lead[field]) lead[field] = raw;
  });
  const unread = (key, what) => {
    warnings.push(`${what} "${lead[key]}" couldn't be read — kept in remarks`);
    extra.push(`${what}: ${lead[key]}`);
    delete lead[key];
  };

  if (!lead.CustomerName) lead.CustomerName = [lead.FirstName, lead.LastName].filter(Boolean).join(" ");
  JOINED_KEYS.forEach((k) => delete lead[k]);

  const numbers = splitPhones(lead.Mobile);
  if (numbers) {
    lead.Mobile = numbers[0];
    if (!lead.AltMobile) lead.AltMobile = numbers[1];
    else extra.push(`Other number: ${numbers[1]}`);
    warnings.push("Two numbers in one cell — split into Mobile and Other mobile");
  }
  for (const k of ["Mobile", "AltMobile"]) if (lead[k]) lead[k] = cleanMobile(lead[k]);

  for (const [key, what] of [["BudgetMin", "Budget from"], ["BudgetMax", "Budget to"]]) {
    if (!lead[key]) continue;
    const b = budgetOf(lead[key]);
    if (!b) { unread(key, what); continue; }
    if (key === "BudgetMax") { lead.BudgetMax = b.max ?? b.min; continue; }
    delete lead.BudgetMin;
    if (b.min !== undefined) lead.BudgetMin = b.min;
    if (b.max !== undefined && !lead.BudgetMax) lead.BudgetMax = String(b.max);
  }

  const read = { ...lead }; // the date stays as it was written, to show and correct
  if (lead.CapturedAt) {
    const when = receivedOn(lead.CapturedAt);
    if (when) { lead.CapturedAt = when.at; lead.DateGenerated = when.day; }
    else { unread("CapturedAt", "Received on"); delete read.CapturedAt; }
  }
  if (extra.length) lead.CustomerRemarks = read.CustomerRemarks = [lead.CustomerRemarks, ...extra].filter(Boolean).join("\n");
  return { lead, read, warnings };
}

/** The lead a mobile already belongs to; its details only for someone who may see that lead. */
async function existingLead(pool, req, id) {
  const rq = pool.request().input("id", sql.Int, id);
  const scope = applyLeadScope(rq, req, "l");
  const r = await rq.query(`SELECT l.LeadUid, l.CustomerName, l.Status, CASE WHEN ${scope} THEN 1 ELSE 0 END AS Mine,
      l.Mobile, ${FILLABLE_KEYS.filter((k) => k !== "CustomerName").map((k) => `l.${k}`).join(", ")}
    FROM dbo.SaLead l WHERE l.Id = @id`);
  const l = r.recordset[0];
  if (!l) return null;
  const current = l.Mine ? Object.fromEntries(["Mobile", ...FILLABLE_KEYS].map((k) => [k, l[k] == null ? "" : String(l[k])])) : undefined;
  return { id, leadUid: l.LeadUid, name: l.CustomerName || "", status: l.Status, current };
}

/** Fills only the blank details of a lead already there, with each change on its history. → what happened, in words. */
async function fillBlanks(pool, match, lead, actor) {
  if (!match?.current) return { reason: "This lead belongs to someone else — left as it is" };
  if (CLOSED_LEAD_STATUSES.includes(match.status)) return { reason: "This lead is closed or already in CRM — left as it is" };
  const min = Number(match.current.BudgetMin || lead.BudgetMin || 0);
  const max = Number(match.current.BudgetMax || lead.BudgetMax || 0);
  const keys = FILLABLE_KEYS.filter((k) => !match.current[k] && lead[k] != null && lead[k] !== ""
    && !(/^Budget/.test(k) && min && max && min > max));
  if (!keys.length) return { reason: "Nothing blank to fill in" };
  const rq = pool.request().input("id", sql.Int, match.id).input("by", sql.Int, actor);
  keys.forEach((k) => (/^Budget/.test(k) ? rq.input(k, sql.Decimal(18, 2), Number(lead[k])) : rq.input(k, sql.NVarChar(200), String(lead[k]).slice(0, 200))));
  await rq.query(`
    ${keys.map((k) => `INSERT INTO dbo.SaLeadAudit (LeadId, Field, OldValue, NewValue, ChangedBy) VALUES (@id, '${k}', NULL, CONVERT(NVARCHAR(200), @${k}), @by);`).join("\n    ")}
    UPDATE dbo.SaLead SET ${keys.map((k) => `${k} = @${k}`).join(", ")}, UpdatedBy = @by, UpdatedAt = SYSDATETIME() WHERE Id = @id;`);
  const labels = Object.fromEntries(IMPORT_FIELDS.map((f) => [f.key, f.label]));
  return { filled: true, reason: `Filled in: ${keys.map((k) => labels[k]).join(", ")}` };
}

router.get("/fields", requirePageRight("sa-leads", "create"), (req, res) => {
  res.json({
    fields: [...IMPORT_FIELDS.map(({ headings, ...f }) => ({ ...f, aliases: headingsOf({ ...f, headings }) })), { ...REMARKS_COLUMN, required: false, category: "Enquiry" }],
    joined: JOINED_KEYS,
    fillable: FILLABLE_KEYS,
    batch: IMPORT_BATCH,
  });
});

router.post("/mapping", requirePageRight("sa-leads", "create"), async (req, res) => {
  const headings = Array.isArray(req.body?.headings) ? req.body.headings.map(String) : [];
  if (!headings.length) return res.status(400).json({ error: "The file has no column headings" });
  try {
    const r = await getPool().request().input("k", sql.Char(64), headingsHash(headings))
      .query("SELECT MappingJson, SourceJson FROM dbo.SaLeadImportMapping WHERE HeadingsKey = @k");
    const saved = r.recordset[0];
    if (saved && req.body?.fresh !== true) {
      const mapping = JSON.parse(saved.MappingJson || "{}");
      return res.json({ mapping, source: JSON.parse(saved.SourceJson || "null"), remembered: true });
    }
    res.json({ mapping: autoMapping(headings), source: null, remembered: false });
  } catch (e) {
    console.error("[sa-lead-import] mapping error:", e.message);
    res.status(500).json({ error: "Couldn't read the saved column matches" });
  }
});

router.post("/run", requirePageRight("sa-leads", "create"), async (req, res) => {
  const b = req.body || {};
  const headings = Array.isArray(b.headings) ? b.headings.map(String) : [];
  const rows = Array.isArray(b.rows) ? b.rows : [];
  const mapping = b.mapping && typeof b.mapping === "object" ? b.mapping : {};
  const dryRun = b.dryRun !== false;
  if (!headings.length) return res.status(400).json({ error: "The file has no column headings" });
  if (rows.length > IMPORT_BATCH) return res.status(400).json({ error: `Send at most ${IMPORT_BATCH} rows at a time` });
  const existing = ["fill", "skip"].includes(b.existing) ? b.existing : "note";
  if (!dryRun && existing === "fill" && !(await hasAnyPageAction(req, "sa-leads", ["edit"]))) {
    return res.status(403).json(await deniedBody("sa-leads", "edit"));
  }
  if (!Object.values(mapping).includes("Mobile")) return res.status(400).json({ error: "Choose which column holds the mobile number" });
  const source = Object.fromEntries(SOURCE_KEYS.filter((k) => b.source?.[k]).map((k) => [k, b.source[k]]));

  try {
    const pool = getPool();
    const actor = actorId(req);
    const seen = new Map(); // mobile → row number, for repeats inside this batch
    const results = [];
    const addedIds = [];
    const via = `the import of ${String(b.fileName || "a file").slice(0, 120)}`;
    for (const [i, cells] of rows.entries()) {
      const rowNo = Number(b.rowNos?.[i] ?? Number(b.firstRowNo || 1) + i);
      const { lead: fromFile, read, warnings } = rowToLead(headings, mapping, cells);
      const seenAs = dryRun ? { data: read, warnings } : {};
      const row = { ...fromFile, ...source };
      const lead = b.distributeNow === true ? row : await withOwner(pool, req, row);
      const check = await createLead(pool, lead, actor, { dryRun: true });
      if (check.error) {
        if (check.status !== 409) {
          results.push({ rowNo, status: "error", reason: check.error, mobile: lead.Mobile || "", ...seenAs });
          continue;
        }
        const match = check.existingLeadId ? await existingLead(pool, req, check.existingLeadId) : null;
        if (dryRun || existing === "skip") {
          results.push({ rowNo, status: "existing", reason: check.error, mobile: lead.Mobile || "", ...seenAs, ...(dryRun ? { match } : { leadUid: match?.leadUid }) });
        } else if (existing === "fill") {
          results.push({ rowNo, status: "existing", mobile: lead.Mobile || "", leadUid: match?.leadUid, ...(await fillBlanks(pool, match, lead, actor)) });
        } else {
          // The real import: note the repeat enquiry on the existing lead.
          const made = await createLead(pool, lead, actor, { repeatVia: via });
          results.push({ rowNo, status: "existing", noted: !!made.noted, leadUid: match?.leadUid, reason: made.noted ? "Noted on the lead as enquired again, follow-up due today" : made.error, mobile: lead.Mobile || "" });
        }
        continue;
      }
      const mobile = check.value.Mobile;
      if (seen.has(mobile)) {
        results.push({ rowNo, status: "repeat", reason: `Same mobile as row ${seen.get(mobile)} in this file`, mobile, ...seenAs });
        continue;
      }
      seen.set(mobile, rowNo);
      if (dryRun) {
        results.push({ rowNo, status: "new", mobile, name: check.value.CustomerName || "", ...seenAs });
        continue;
      }
      const made = await createLead(pool, lead, actor, { welcome: b.sendWelcome === true, repeatVia: via });
      if (!made.error) addedIds.push(made.id);
      results.push(made.error
        ? { rowNo, status: made.status === 409 ? "existing" : "error", reason: made.noted ? `${made.error} — noted on it as enquired again, follow-up due today` : made.error, mobile }
        : { rowNo, status: "added", mobile, leadUid: made.uid });
    }

    // Hand the new leads to team leads now, by the standing distribution rules.
    let distributed = 0;
    if (!dryRun && b.distributeNow === true && addedIds.length) {
      const d = await autoDistribute(pool, 1, actor, addedIds);
      distributed = d.distributedCount;
      alertAssignedMany(pool, d.assigned);
    }

    // Remember how this file's columns matched (and its source) once something is imported.
    const columns = Array.isArray(b.remember?.headings) && b.remember.mapping ? b.remember : { headings, mapping };
    if (!dryRun) {
      await pool.request()
        .input("k", sql.Char(64), headingsHash(columns.headings.map(String)))
        .input("m", sql.NVarChar(sql.MAX), JSON.stringify(columns.mapping))
        .input("s", sql.NVarChar(sql.MAX), JSON.stringify(source))
        .input("u", sql.Int, actor)
        .query(`
          MERGE dbo.SaLeadImportMapping AS t
          USING (SELECT @k AS HeadingsKey) AS s ON t.HeadingsKey = s.HeadingsKey
          WHEN MATCHED THEN UPDATE SET MappingJson = @m, SourceJson = @s, UsedCount = t.UsedCount + 1, UpdatedBy = @u, UpdatedAt = SYSDATETIME()
          WHEN NOT MATCHED THEN INSERT (HeadingsKey, MappingJson, SourceJson, UsedCount, UpdatedBy) VALUES (@k, @m, @s, 1, @u);
        `);
    }
    res.json({ results, distributed });
  } catch (e) {
    console.error("[sa-lead-import] run error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

module.exports = Object.assign(router, { rowToLead, budgetOf, receivedOn });
