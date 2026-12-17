"use strict";

/**
 * backend/baseline/apply.js — builds an EMPTY database from baseline/snapshot/ (used by `node migrate.js init`).
 *
 * Refuses to touch a database that already has tables. Runs on one connection (IDENTITY_INSERT is per session).
 * Order: schema (retried until nothing more succeeds, since views and functions can depend on each other), the
 * reference data inside a transaction, foreign keys, triggers, then the migration history rows.
 */

const fs = require("fs");
const path = require("path");
const sql = require("mssql");

const DIR = path.join(__dirname, "snapshot");

// snapshot.js separates batches with a line holding only GO. Batches are kept exactly as written (view, function
// and trigger text is stored as SQL Server holds it); batches with nothing but comments are skipped.
const batches = (file) =>
  fs.readFileSync(path.join(DIR, file), "utf8")
    .split(/\r?\nGO\r?\n/)
    .filter((b) => b.split(/\r?\n/).some((l) => l.trim() && !l.trim().startsWith("--")));

// Counts what the database already holds: tables (other than the migration history), views/functions/procedures,
// and migration history rows.
async function contents(pool) {
  const r = await pool.request().query(`
    SELECT
      (SELECT COUNT(*) FROM sys.tables WHERE is_ms_shipped = 0 AND name <> '__Migrations') AS tables,
      (SELECT COUNT(*) FROM sys.objects WHERE is_ms_shipped = 0 AND type IN ('V','P','FN','IF','TF')) AS modules,
      CASE WHEN OBJECT_ID('dbo.__Migrations') IS NULL THEN 0 ELSE 1 END AS hasHistory`);
  const { tables, modules, hasHistory } = r.recordset[0];
  let history = 0;
  if (hasHistory) history = (await pool.request().query("SELECT COUNT(*) AS n FROM dbo.__Migrations")).recordset[0].n;
  return { tables, modules, history };
}

async function assertEmpty(pool) {
  const { tables, modules, history } = await contents(pool);
  if (tables || modules || history) {
    throw new Error(`init only builds an empty database; this one has ${tables} table(s), ${modules} view/function/procedure(s) and ${history} migration row(s). Use "node migrate.js up" for an existing database.`);
  }
}

// Runs every statement, retrying the ones that failed while each pass still gets at least one more through.
async function runUntilStable(pool, stmts, log) {
  let pending = stmts;
  for (let pass = 1; pending.length; pass++) {
    const failed = [];
    for (const s of pending) {
      try { await pool.request().batch(s); } catch (err) { failed.push({ s, err }); }
    }
    log(`  schema pass ${pass}: ${pending.length - failed.length} of ${pending.length} statement(s) applied`);
    if (failed.length === pending.length) {
      const detail = failed.slice(0, 10).map((f) => `  - ${f.err.message}\n    ${f.s.split("\n")[0].slice(0, 160)}`).join("\n");
      throw new Error(`${failed.length} schema statement(s) could not be applied:\n${detail}`);
    }
    pending = failed.map((f) => f.s);
  }
}

async function runAll(target, stmts) {
  for (const s of stmts) {
    try {
      await target.request().batch(s);
    } catch (err) {
      err.message = `${err.message}\n    in: ${s.split("\n").find((l) => !/^SET IDENTITY_INSERT/.test(l)).slice(0, 160)}`;
      throw err;
    }
  }
}

/**
 * @param {object} dbConfig  mssql config for the target database
 * @param {(msg: string) => void} [log]
 * @returns {Promise<string[]>} the migration names recorded as applied
 */
async function applyBaseline(dbConfig, log = console.log) {
  const manifest = JSON.parse(fs.readFileSync(path.join(DIR, "migrations.json"), "utf8"));
  const pool = new sql.ConnectionPool({ ...dbConfig, pool: { max: 1, min: 1 }, requestTimeout: 600000 });
  await pool.connect();
  try {
    await assertEmpty(pool);
    log(`Building from the baseline snapshot of ${manifest.generatedAt} (${manifest.tables} tables, ${manifest.migrations.length} migrations).`);

    // Columns take the database's collation, so match the source before creating anything.
    const current = (await pool.request().query("SELECT CONVERT(nvarchar(128), DATABASEPROPERTYEX(DB_NAME(), 'Collation')) AS c")).recordset[0].c;
    if (manifest.collation && current !== manifest.collation) {
      if (!/^[A-Za-z0-9_]+$/.test(manifest.collation)) throw new Error(`Unexpected collation name ${manifest.collation}`);
      await pool.request().batch(`ALTER DATABASE CURRENT COLLATE ${manifest.collation}`);
      log(`  collation changed from ${current} to ${manifest.collation}`);
    }

    await runUntilStable(pool, batches("1-schema.sql"), log);

    const tx = new sql.Transaction(pool);
    await tx.begin();
    try {
      await runAll(tx, batches("2-data.sql"));
      await tx.commit();
    } catch (err) {
      await tx.rollback().catch(() => {});
      throw err;
    }
    log(`  reference data loaded (${Object.values(manifest.referenceRows).reduce((a, b) => a + b, 0)} rows)`);

    await runAll(pool, batches("3-foreign-keys.sql"));
    log(`  ${manifest.foreignKeys} foreign key(s) added`);
    await runAll(pool, batches("4-triggers.sql"));
    log("  triggers added");

    await pool.request().batch(`
      IF OBJECT_ID('dbo.__Migrations') IS NULL
        CREATE TABLE dbo.__Migrations (
          name        NVARCHAR(255) NOT NULL PRIMARY KEY,
          applied_at  DATETIME2     NOT NULL DEFAULT GETUTCDATE()
        );`);
    const table = new sql.Table("dbo.__Migrations");
    table.columns.add("name", sql.NVarChar(255), { nullable: false });
    for (const name of manifest.migrations) table.rows.add(name);
    await pool.request().bulk(table);
    log(`  ${manifest.migrations.length} migration(s) recorded as applied`);
    return manifest.migrations;
  } finally {
    await pool.close();
  }
}

/** True when the database has no tables, views, functions, procedures or migration history. */
async function isEmptyDatabase(pool) {
  const { tables, modules, history } = await contents(pool);
  return !tables && !modules && !history;
}

module.exports = { applyBaseline, batches, isEmptyDatabase };
