/**
 * Candidates ← one linked Google Sheet (shared "Anyone with the link can view").
 * Every 15 minutes, when Auto sync is on, the sheet is read as CSV and its new rows are added as candidates.
 * A row already in Candidates (same e-mail; or same phone when the row has no e-mail) is skipped, so the same sheet
 * can keep growing. Rows with problems are reported on the Candidates page and the person who linked the sheet is
 * notified when new problems appear. Only the sheet id and tab gid are taken from the link: requests always go to
 * docs.google.com.
 */
const { getPool, sql } = require("../db");
const { bumpCacheVersion } = require("../redis");

const SYNC_EVERY_MS = 15 * 60 * 1000;
const MAX_ROWS = 2000;

// Heading spellings accepted (letters/digits only, lower case) — the same as the Excel import template.
const ALIASES = {
  name: ["name", "candidatename", "fullname"],
  contact: ["contact", "phone", "mobile", "contactno", "phoneno", "mobileno"],
  email: ["email", "emailid", "emailaddress"],
  qualification: ["qualification", "education"],
  experience: ["experience", "exp"],
  expectedSalary: ["expectedsalary", "expectedctc", "expsalary"],
  currentSalary: ["currentsalary", "currentctc"],
  noticePeriod: ["noticeperiod", "notice"],
  interviewStatus: ["interviewresult", "interviewstatus", "result"],
  remarks: ["remarks", "remark", "notes"],
  status: ["status", "active", "isactive"],
};

class SheetError extends Error {}

// The request always goes to this host: the link only supplies the sheet id (a fixed alphabet, URL-encoded on the
// way in) and the tab number (parsed to an integer), so a pasted link can't point the server anywhere else.
const SHEETS_ORIGIN = "https://docs.google.com";

function sheetExportUrl(link) {
  const s = String(link || "").trim();
  const id = s.match(/docs\.google\.com\/spreadsheets\/d\/([a-zA-Z0-9_-]{20,})/)?.[1];
  if (!id) throw new SheetError("Paste a Google Sheets link (https://docs.google.com/spreadsheets/d/…).");
  const gid = Number.parseInt(s.match(/[#&?]gid=(\d+)/)?.[1] ?? "", 10);
  const url = new URL(`/spreadsheets/d/${encodeURIComponent(id)}/export`, SHEETS_ORIGIN);
  url.searchParams.set("format", "csv");
  if (Number.isSafeInteger(gid)) url.searchParams.set("gid", String(gid));
  return url.href;
}

async function fetchSheetCsv(link) {
  const url = sheetExportUrl(link);
  let r;
  try {
    r = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(20_000) });
  } catch {
    throw new SheetError("Google Sheets didn't answer. Try again in a minute.");
  }
  const type = r.headers.get("content-type") || "";
  if (!r.ok || !/csv|text\/plain/i.test(type)) {
    throw new SheetError("Couldn't open that sheet. In Google Sheets choose Share → General access → \"Anyone with the link\" (Viewer).");
  }
  const text = await r.text();
  if (text.length > 10 * 1024 * 1024) throw new SheetError("The sheet is too large (over 10 MB).");
  return text;
}

/** RFC 4180 CSV → rows of cells. */
function parseCsv(text) {
  const rows = [];
  let row = [], cell = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; }
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === ",") { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell); rows.push(row); row = []; cell = "";
    } else cell += ch;
  }
  if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

/** CSV text → [{ rowNo, cells }] keyed like the import (rowNo = the sheet's row number). */
function sheetRows(text) {
  const grid = parseCsv(text.replace(/^﻿/, ""));
  const head = (grid[0] || []).map((h) => String(h).toLowerCase().replace(/[^a-z0-9]/g, ""));
  const col = {};
  for (const [key, names] of Object.entries(ALIASES)) {
    const i = head.findIndex((h) => names.includes(h));
    if (i >= 0) col[key] = i;
  }
  if (col.name == null) throw new SheetError("The sheet has no Name column in row 1. Use the same headings as the import template.");
  const out = [];
  for (let r = 1; r < grid.length; r++) {
    const cells = {};
    for (const [key, i] of Object.entries(col)) cells[key] = String(grid[r][i] ?? "").trim();
    if (Object.values(cells).every((v) => !v)) continue; // blank line
    out.push({ rowNo: r + 1, cells });
  }
  return out;
}

const phoneKey = (v) => { const d = String(v || "").replace(/\D/g, ""); return d.length >= 7 ? d.slice(-10) : null; };

/**
 * Splits rows into new / skipped (already a candidate, or repeated in the sheet) / problems, using validateImportRow.
 * `existing` = [{ Email, Contact }].
 */
function classify(rows, existing, validateImportRow) {
  const emails = new Set(existing.filter((e) => e.Email).map((e) => e.Email.toLowerCase()));
  const phones = new Set(existing.map((e) => phoneKey(e.Contact)).filter(Boolean));
  const fresh = [], skipped = [], problems = [];
  for (const r of rows) {
    const { errors, record } = validateImportRow(r.cells);
    const email = record.email ? record.email.toLowerCase() : null;
    const phone = phoneKey(record.contact);
    const known = email ? emails.has(email) : phone ? phones.has(phone) : false;
    if (known) { skipped.push({ rowNo: r.rowNo, name: record.name }); continue; }
    if (errors.length) { problems.push({ rowNo: r.rowNo, name: record.name, errors }); continue; }
    fresh.push({ rowNo: r.rowNo, record });
    if (email) emails.add(email); // a repeat later in the same sheet is then skipped
    if (phone) phones.add(phone);
  }
  return { fresh, skipped, problems };
}

/** Inserts candidates in one transaction; codes continue from the highest CAND- number. */
async function insertCandidates(pool, records, createdBy) {
  if (!records.length) return 0;
  const tx = new sql.Transaction(pool);
  await tx.begin();
  try {
    const max = await new sql.Request(tx).query(`
      SELECT ISNULL(MAX(TRY_CAST(SUBSTRING(CandidateCode, 6, 10) AS INT)), 0) AS MaxSeq
      FROM dbo.CandidateMaster WITH (UPDLOCK, HOLDLOCK) WHERE CandidateCode LIKE 'CAND-%'`);
    let seq = max.recordset[0].MaxSeq || 0;
    // Re-checked under the lock, so two syncs (or a sync and a manual import) never add the same person twice.
    const now = (await new sql.Request(tx).query("SELECT Email, Contact FROM dbo.CandidateMaster WITH (UPDLOCK, HOLDLOCK)")).recordset;
    const emails = new Set(now.filter((e) => e.Email).map((e) => e.Email.toLowerCase()));
    const phones = new Set(now.map((e) => phoneKey(e.Contact)).filter(Boolean));
    records = records.filter((d) => (d.email ? !emails.has(d.email.toLowerCase()) : !(phoneKey(d.contact) && phones.has(phoneKey(d.contact)))));
    for (const d of records) {
      seq += 1;
      await new sql.Request(tx)
        .input("CandidateCode", sql.NVarChar(30), `CAND-${String(seq).padStart(5, "0")}`)
        .input("CandidateName", sql.NVarChar(150), d.name)
        .input("Contact", sql.NVarChar(20), d.contact)
        .input("Email", sql.NVarChar(150), d.email)
        .input("Qualification", sql.NVarChar(200), d.qualification)
        .input("Experience", sql.NVarChar(50), d.experience)
        .input("ExpectedSalary", sql.Decimal(12, 2), d.expectedSalary)
        .input("CurrentSalary", sql.Decimal(12, 2), d.currentSalary)
        .input("NoticePeriod", sql.NVarChar(50), d.noticePeriod)
        .input("InterviewStatus", sql.NVarChar(30), d.interviewStatus)
        .input("Remarks", sql.NVarChar(1000), d.remarks)
        .input("IsActive", sql.Bit, d.isActive ? 1 : 0)
        .input("CreatedBy", sql.NVarChar(150), createdBy)
        .query(`
          INSERT INTO dbo.CandidateMaster (
            CandidateCode, CandidateName, Contact, Email, Qualification, Experience,
            ExpectedSalary, CurrentSalary, NoticePeriod, InterviewStatus, Remarks, IsActive, CreatedBy, CreatedAt
          ) VALUES (
            @CandidateCode, @CandidateName, @Contact, @Email, @Qualification, @Experience,
            @ExpectedSalary, @CurrentSalary, @NoticePeriod, @InterviewStatus, @Remarks, @IsActive, @CreatedBy, SYSDATETIME()
          )`);
    }
    await tx.commit();
  } catch (e) {
    try { await tx.rollback(); } catch { /* already aborted */ }
    throw e;
  }
  if (records.length) await bumpCacheVersion("candidate-master");
  return records.length;
}

async function ready(pool) {
  const r = await pool.request().query("SELECT OBJECT_ID('dbo.CandidateSheetSync','U') AS T");
  return r.recordset[0].T != null;
}

async function getConfig(pool) {
  if (!(await ready(pool))) return { ready: false };
  const r = await pool.request().query("SELECT * FROM dbo.CandidateSheetSync WHERE Id = 1");
  const c = r.recordset[0];
  let problems = [];
  try { problems = c?.LastProblems ? JSON.parse(c.LastProblems) : []; } catch { /* keep [] */ }
  return {
    ready: true,
    sheetUrl: c?.SheetUrl || "",
    autoSync: !!c?.AutoSync,
    lastSyncAt: c?.LastSyncAt || null,
    lastAdded: c?.LastAdded ?? null,
    lastSkipped: c?.LastSkipped ?? null,
    lastFailed: c?.LastFailed ?? null,
    lastError: c?.LastError || null,
    problems,
    updatedByName: c?.UpdatedByName || null,
    updatedAt: c?.UpdatedAt || null,
    everyMinutes: SYNC_EVERY_MS / 60000,
  };
}

async function saveConfig(pool, { sheetUrl, autoSync }, user) {
  if (!(await ready(pool))) throw new SheetError("Sheet sync isn't set up on the server yet (migration 751).");
  const url = String(sheetUrl || "").trim();
  if (url) sheetExportUrl(url); // throws on a non-Google link
  if (autoSync && !url) throw new SheetError("Paste the Google Sheets link first.");
  await pool.request()
    .input("U", sql.NVarChar(500), url || null)
    .input("A", sql.Bit, autoSync ? 1 : 0)
    .input("By", sql.Int, user?.userId ?? user?.id ?? null)
    .input("ByName", sql.NVarChar(150), user?.name || user?.email || null)
    .query(`
      MERGE dbo.CandidateSheetSync AS t USING (SELECT 1 AS Id) AS s ON t.Id = s.Id
      WHEN MATCHED THEN UPDATE SET
        -- a different sheet starts with a clean result
        LastSyncAt = CASE WHEN ISNULL(t.SheetUrl, N'') = ISNULL(@U, N'') THEN t.LastSyncAt END,
        LastAdded = CASE WHEN ISNULL(t.SheetUrl, N'') = ISNULL(@U, N'') THEN t.LastAdded END,
        LastSkipped = CASE WHEN ISNULL(t.SheetUrl, N'') = ISNULL(@U, N'') THEN t.LastSkipped END,
        LastFailed = CASE WHEN ISNULL(t.SheetUrl, N'') = ISNULL(@U, N'') THEN t.LastFailed END,
        LastError = CASE WHEN ISNULL(t.SheetUrl, N'') = ISNULL(@U, N'') THEN t.LastError END,
        LastProblems = CASE WHEN ISNULL(t.SheetUrl, N'') = ISNULL(@U, N'') THEN t.LastProblems END,
        SheetUrl = @U, AutoSync = @A, UpdatedBy = @By, UpdatedByName = @ByName, UpdatedAt = SYSUTCDATETIME()
      WHEN NOT MATCHED THEN INSERT (Id, SheetUrl, AutoSync, UpdatedBy, UpdatedByName, UpdatedAt)
        VALUES (1, @U, @A, @By, @ByName, SYSUTCDATETIME());`);
  return getConfig(pool);
}

let running = false;

/** Reads the linked sheet and adds its new rows. Returns the stored result. */
async function syncNow(pool, { by } = {}) {
  const cfg = await getConfig(pool);
  if (!cfg.ready) throw new SheetError("Sheet sync isn't set up on the server yet (migration 751).");
  if (!cfg.sheetUrl) throw new SheetError("Link a Google Sheet first.");
  if (running) throw new SheetError("A sync is already running. Try again in a moment.");
  running = true;
  const { validateImportRow } = require("../routes/candidateMaster");
  let added = 0, skipped = 0, problems = [], error = null;
  try {
    const rows = sheetRows(await fetchSheetCsv(cfg.sheetUrl));
    if (rows.length > MAX_ROWS) throw new SheetError(`The sheet has ${rows.length} rows; sync reads at most ${MAX_ROWS}.`);
    const existing = (await pool.request().query("SELECT Email, Contact FROM dbo.CandidateMaster")).recordset;
    const c = classify(rows, existing, validateImportRow);
    skipped = c.skipped.length;
    problems = c.problems;
    added = await insertCandidates(pool, c.fresh.map((f) => f.record), by || "Google Sheet sync");
  } catch (e) {
    error = e instanceof SheetError ? e.message : "The sync failed on the server. It will try again on the next run.";
    if (!(e instanceof SheetError)) console.error("[candidate-sheet-sync]", e.message);
  } finally {
    running = false;
  }
  const before = JSON.stringify(cfg.problems || []);
  await pool.request()
    .input("Added", sql.Int, added).input("Skipped", sql.Int, skipped).input("Failed", sql.Int, problems.length)
    .input("Err", sql.NVarChar(500), error)
    .input("P", sql.NVarChar(sql.MAX), problems.length ? JSON.stringify(problems.slice(0, 200)) : null)
    .query(`UPDATE dbo.CandidateSheetSync SET LastSyncAt = SYSUTCDATETIME(), LastAdded = @Added, LastSkipped = @Skipped,
              LastFailed = @Failed, LastError = @Err, LastProblems = @P WHERE Id = 1`);
  await notifyOwner(pool, cfg, { added, problems, error, changed: before !== JSON.stringify(problems.slice(0, 200)) || error !== cfg.lastError });
  return getConfig(pool);
}

async function notifyOwner(pool, cfg, { added, problems, error, changed }) {
  const r = await pool.request().query("SELECT UpdatedBy FROM dbo.CandidateSheetSync WHERE Id = 1");
  const uid = r.recordset[0]?.UpdatedBy;
  if (!uid) return;
  const { emitNotification } = require("./notify");
  if (added) {
    await emitNotification(pool, uid, "candidate_sheet_sync", "Candidates added from Google Sheet",
      `${added} new candidate${added === 1 ? "" : "s"} added from the linked Google Sheet.`, null, "candidate-master").catch(() => {});
  }
  if (changed && (error || problems.length)) {
    await emitNotification(pool, uid, "candidate_sheet_sync", "Google Sheet sync needs attention",
      error || `${problems.length} row${problems.length === 1 ? "" : "s"} in the linked sheet couldn't be added. See Candidates → Linked Google Sheet.`,
      null, "candidate-master").catch(() => {});
  }
}

let timer = null;
function startSheetSync() {
  if (timer) return;
  const run = async () => {
    try {
      const pool = getPool();
      const cfg = await getConfig(pool);
      if (!cfg.ready || !cfg.autoSync || !cfg.sheetUrl) return;
      const out = await syncNow(pool);
      if (out.lastAdded) console.log(`[candidate-sheet-sync] ${out.lastAdded} candidate(s) added`);
    } catch (e) {
      if (!(e instanceof SheetError)) console.error("[candidate-sheet-sync] run failed:", e.message);
    }
  };
  setTimeout(run, 2 * 60 * 1000);
  timer = setInterval(run, SYNC_EVERY_MS);
}

module.exports = { fetchSheetCsv, sheetRows, parseCsv, classify, getConfig, saveConfig, syncNow, startSheetSync, SheetError, phoneKey };
