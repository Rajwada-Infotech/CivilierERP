"use strict";

/**
 * backend/migrate.js
 *
 * Run with:
 *   node migrate.js up        — apply all pending migrations
 *   node migrate.js down      — roll back the last applied migration
 *   node migrate.js status    — list applied / pending migrations
 *   node migrate.js up --to 010-brs-index.sql   — apply up to a specific file
 *   node migrate.js init      — build an EMPTY database from baseline/snapshot/, then apply newer migrations
 *       --admin-email <email> [--admin-name <name>]   also create the first super_admin login; its password
 *                                                     comes from the INIT_ADMIN_PASSWORD environment variable
 *
 * Tracking table: dbo.__Migrations  (created automatically on first run)
 */

require("./config/env").loadEnv(); // loads backend/.env via dotenv
const path  = require("path");
const fs    = require("fs");
const { Umzug } = require("umzug");
const sql   = require("mssql");
const logger = require("./logger");

function envBool(name, defaultValue) {
  const value = process.env[name];
  if (value === undefined || value === "") return defaultValue;
  return ["1", "true", "yes", "on"].includes(String(value).toLowerCase());
}

// ─── DB pool (reuse config/db.js pattern) ────────────────────────────────────
const dbConfig = {
  server:   process.env.DB_SERVER,
  database: process.env.DB_NAME,
  user:     process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  port:     parseInt(process.env.DB_PORT || "1433", 10),
  options: {
    encrypt: envBool("DB_ENCRYPT", process.env.NODE_ENV === "production"),
    trustServerCertificate: envBool(
      "DB_TRUST_SERVER_CERTIFICATE",
      process.env.NODE_ENV !== "production",
    ),
  },
  pool: { max: 3, min: 0, idleTimeoutMillis: 30000 },
};

// ─── Renamed migration files ──────────────────────────────────────────────────
// Migrations are tracked by file name, so a renamed file would look new and run again. Each pair here moves the
// history row from the old name to the new one as the run reads its history (before umzug works out what is
// pending), so a database that already ran the old file skips the new one. Only fires when the old name is logged
// and the new one isn't; a fresh database just runs the new file.
// A migration only RENUMBERED (same name after the number, e.g. 752-flexible-week-off.sql -> 753-flexible-week-off.sql,
// as happens when two branches pick the same number) needs no entry here: renumberedHistory() finds those itself.
const RENAMED_MIGRATIONS = [
  // A space in the file name.
  ["093b-seed-wo-po-doctype .sql", "093b-seed-wo-po-doctype-po-columns.sql"],
  // Two seeds shared the 122- prefix. Re-running this one would bring back the insidework-dashboard page that
  // migration 130 renamed to civilworkdpr-dashboard.
  ["122-seed-insidework-page-definitions.sql", "122b-seed-insidework-page-definitions.sql"],
];

// ─── Custom MSSQL storage  ────────────────────────────────────────────────────
// Umzug's built-in storages target SQLite/Postgres; we wire our own for MSSQL.
function makeMssqlStorage(getPool) {
  const TABLE = "dbo.__Migrations";

  async function applyRenames(pool) {
    for (const [from, to] of RENAMED_MIGRATIONS) {
      const r = await pool.request()
        .input("from", sql.NVarChar(255), from)
        .input("to", sql.NVarChar(255), to)
        .query(`UPDATE ${TABLE} SET name = @to
                WHERE name = @from AND NOT EXISTS (SELECT 1 FROM ${TABLE} WHERE name = @to)`);
      if (r.rowsAffected[0]) logger.info({ from, to }, "Migration history renamed");
    }
  }

  // A logged migration whose file is gone, when exactly one not-yet-logged file has the same name after its number
  // ("751-crm-parking-only-booking.sql" -> "763-crm-parking-only-booking.sql"): the file was renumbered, so its
  // history row moves to the new name instead of the file running a second time.
  async function applyRenumbers(pool) {
    const slug = (n) => { const m = /^\d+[a-z]?[-_](.+)$/i.exec(n); return m ? m[1].toLowerCase() : null; };
    const files = migrationFileNames();
    const fileSet = new Set(files);
    const logged = new Set((await pool.request().query(`SELECT name FROM ${TABLE}`)).recordset.map((r) => r.name));
    for (const old of [...logged].sort()) {
      if (fileSet.has(old) || !slug(old)) continue;
      const candidates = files.filter((f) => !logged.has(f) && slug(f) === slug(old));
      if (candidates.length !== 1) continue;
      const to = candidates[0];
      const r = await pool.request()
        .input("from", sql.NVarChar(255), old)
        .input("to", sql.NVarChar(255), to)
        .query(`UPDATE ${TABLE} SET name = @to
                WHERE name = @from AND NOT EXISTS (SELECT 1 FROM ${TABLE} WHERE name = @to)`);
      if (r.rowsAffected[0]) {
        logged.delete(old);
        logged.add(to);
        logger.info({ from: old, to }, "Renumbered migration: history moved to the new name");
        console.log(`  ${old} was renumbered to ${to}: recorded as already applied`);
      }
    }
  }

  async function ensureTable(pool) {
    await pool.request().query(`
      IF NOT EXISTS (
        SELECT 1 FROM INFORMATION_SCHEMA.TABLES
        WHERE TABLE_SCHEMA = 'dbo' AND TABLE_NAME = '__Migrations'
      )
      CREATE TABLE ${TABLE} (
        name        NVARCHAR(255) NOT NULL PRIMARY KEY,
        applied_at  DATETIME2     NOT NULL DEFAULT GETUTCDATE()
      );
    `);
  }

  return {
    async logMigration({ name }) {
      const pool = await getPool();
      await ensureTable(pool);
      await pool.request()
        .input("name", sql.NVarChar(255), name)
        .query(`INSERT INTO ${TABLE} (name) VALUES (@name)`);
    },
    async unlogMigration({ name }) {
      const pool = await getPool();
      await ensureTable(pool);
      await pool.request()
        .input("name", sql.NVarChar(255), name)
        .query(`DELETE FROM ${TABLE} WHERE name = @name`);
    },
    async executed() {
      const pool = await getPool();
      await ensureTable(pool);
      await applyRenames(pool);
      await applyRenumbers(pool);
      const result = await pool.request()
        .query(`SELECT name FROM ${TABLE} ORDER BY name ASC`);
      return result.recordset.map((r) => r.name);
    },
  };
}

// ─── Pool singleton ───────────────────────────────────────────────────────────
let _pool = null;
async function getPool() {
  if (!_pool) _pool = await sql.connect(dbConfig);
  return _pool;
}

// ─── Build umzug instance ─────────────────────────────────────────────────────
const MIGRATIONS_DIR = path.join(__dirname, "migrations");

const umzug = new Umzug({
  migrations: {
    // "**/*.sql" so dated subfolders (e.g. migrations/210626/*.sql) are
    // picked up too, not just files directly under migrations/. Umzug
    // tracks each migration by basename only (path.basename(filepath) —
    // see umzug/lib/umzug.js), so filenames must stay unique across the
    // whole tree, including inside dated subfolders — two files named
    // the same thing in different folders would collide as one tracked
    // migration. Sort order is by full relative path, so a dated folder
    // like "210626/" sorts wherever its leading character falls among
    // existing NNN- prefixes (currently after everything through "199-").
    glob: ["**/*.sql", { cwd: MIGRATIONS_DIR }],

    resolve({ name, path: filePath }) {
      return {
        name,
        up: async () => {
          const pool = await getPool();
          const raw  = fs.readFileSync(filePath, "utf8");

          // Split on GO (T-SQL batch separator) so multi-batch files work.
          const batches = raw
            .split(/^\s*GO\s*$/im)
            .map((b) => b.trim())
            .filter(Boolean);

          for (const batch of batches) {
            await pool.request().query(batch);
          }
          logger.info({ migration: name }, "Migration applied");
        },
        // No down scripts — add them when needed per migration.
        down: async () => {
          logger.warn({ migration: name }, "No down migration defined — skipping");
        },
      };
    },
  },

  storage: makeMssqlStorage(getPool),

  logger: {
    info:  (msg) => logger.info(msg),
    warn:  (msg) => logger.warn(msg),
    error: (msg) => logger.error(msg),
    debug: (msg) => logger.debug(msg),
  },
});

// Every migration file's tracked name (its basename), across the whole tree —
// the same set umzug's "**/*.sql" glob finds.
function migrationFileNames(dir = MIGRATIONS_DIR) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory()
      ? migrationFileNames(path.join(dir, e.name))
      : e.name.toLowerCase().endsWith(".sql") ? [e.name] : [],
  );
}

function nextMigrationNumber(names) {
  const nums = names.map((n) => parseInt(n, 10)).filter(Number.isFinite);
  return (nums.length ? Math.max(...nums) : 0) + 1;
}

// ─── CLI ──────────────────────────────────────────────────────────────────────
async function main() {
  const [,, command = "status", ...rest] = process.argv;

  try {
    switch (command) {
      case "up": {
        const toFlag = rest.indexOf("--to");
        const opts   = toFlag !== -1 ? { to: rest[toFlag + 1] } : {};
        // An empty database cannot be built by replaying migrations (the early ones assume tables that existed before
        // migrations did), so build it from the baseline snapshot first, as "init" does, then run the newer ones.
        const { applyBaseline, isEmptyDatabase } = require("./baseline/apply");
        if (await isEmptyDatabase(await getPool())) {
          console.log("Empty database: building it from the baseline snapshot first (as `npm run migrate:init`).");
          await applyBaseline(dbConfig, (m) => console.log(m));
          console.log("  No login was created. For the first super_admin, use `npm run migrate:init` on an empty database instead (see baseline/README.md).");
        }
        const applied = await umzug.up(opts);
        if (applied.length === 0) {
          console.log("✓  No pending migrations.");
        } else {
          console.log(`✓  Applied ${applied.length} migration(s):`);
          applied.forEach((m) => console.log(`   • ${m.name}`));
        }
        break;
      }

      case "init": {
        const { applyBaseline } = require("./baseline/apply");
        const flag = (n) => { const i = rest.indexOf(n); return i === -1 ? null : rest[i + 1]; };
        const adminEmail = flag("--admin-email");
        const adminPassword = process.env.INIT_ADMIN_PASSWORD;
        if (adminEmail && !adminPassword) throw new Error("Set INIT_ADMIN_PASSWORD to give the first admin a password.");

        await applyBaseline(dbConfig, (m) => console.log(m));
        if (adminEmail) {
          const bcrypt = require("bcrypt");
          const pool = await getPool();
          await pool.request()
            .input("name", sql.NVarChar(255), flag("--admin-name") || "Administrator")
            .input("email", sql.NVarChar(255), adminEmail)
            .input("password", sql.NVarChar(255), await bcrypt.hash(adminPassword, 12))
            .query(`INSERT INTO dbo.users (name, email, password, RoleId)
                    SELECT @name, @email, @password, RId FROM dbo.Role WHERE RName = 'super_admin'`);
          console.log(`  super_admin login created for ${adminEmail}`);
        }
        const applied = await umzug.up();
        console.log(applied.length
          ? `✓  Database built; then applied ${applied.length} newer migration(s): ${applied.map((m) => m.name).join(", ")}`
          : "✓  Database built; no newer migrations.");
        break;
      }

      case "down": {
        const rolled = await umzug.down();
        if (rolled.length === 0) {
          console.log("✓  Nothing to roll back.");
        } else {
          console.log(`↩  Rolled back: ${rolled.map((m) => m.name).join(", ")}`);
        }
        break;
      }

      case "status": {
        const pending  = await umzug.pending();
        const executed = await umzug.executed();
        console.log(`\nApplied  (${executed.length}):`);
        executed.forEach((m) => console.log(`  ✓  ${m.name}`));
        console.log(`\nPending  (${pending.length}):`);
        pending.forEach((m)  => console.log(`  …  ${m.name}`));
        console.log();
        break;
      }

      // Records in __Migrations whose file no longer exists — left behind
      // when a migration is renamed or renumbered (umzug keys on the file
      // name). They're harmless to `up`, but they make the history lie.
      // Lists them; `--delete` removes them.
      case "orphans": {
        const onDisk = new Set(migrationFileNames());
        // Read the table itself: umzug.executed() drops records whose file is gone.
        const recorded = (await (await getPool()).request().query("SELECT name FROM dbo.__Migrations")).recordset;
        const orphans = recorded.map((r) => r.name).filter((n) => !onDisk.has(n)).sort();
        if (!orphans.length) {
          console.log("✓  Every applied migration still has its file.");
          break;
        }
        console.log(`${orphans.length} applied migration record(s) with no file:`);
        orphans.forEach((n) => console.log(`  ✗  ${n}`));
        if (!rest.includes("--delete")) {
          console.log("\nRun with --delete to remove these records.");
          break;
        }
        const pool = await getPool();
        const tx = new sql.Transaction(pool);
        await tx.begin();
        try {
          for (const name of orphans) {
            await new sql.Request(tx).input("name", sql.NVarChar(255), name)
              .query("DELETE FROM dbo.__Migrations WHERE name = @name");
          }
          await tx.commit();
        } catch (e) {
          await tx.rollback();
          throw e;
        }
        console.log(`\n✓  Removed ${orphans.length} record(s).`);
        break;
      }

      // The number to give a new migration: one past the highest in use.
      // Numbers are shared across modules, so always take it from here
      // rather than from the last file in your own module.
      case "next": {
        console.log(String(nextMigrationNumber(migrationFileNames())));
        break;
      }

      default:
        console.error(`Unknown command: ${command}`);
        console.error("Usage: node migrate.js [up|down|status|init|orphans [--delete]|next] [--to <migration-name>]");
        process.exit(1);
    }
  } catch (err) {
    logger.error({ err }, "Migration failed");
    console.error("\n✗  Migration error:", err.message);
    process.exit(1);
  } finally {
    if (_pool) await _pool.close();
  }
}

main();