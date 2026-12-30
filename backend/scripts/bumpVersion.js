// backend/scripts/bumpVersion.js
// Adds one dbo.Version row per deploy; the sidebar, login page and landing page show the newest row (GET /api/app-version).
//
//   app version  bumps the patch on every deploy (0.6.9 → 0.6.10). BUMP=minor or BUMP=major bumps that part
//                instead and zeroes the parts below it. A part that would pass 100 rolls over into the one above
//                (0.6.100 → 0.7.0, 0.100.100 → 1.0.0).
//   db version   bumps the patch only when this deploy applied migrations the previous row hadn't seen
//                (the newest name in dbo.__Migrations, compared by its number). DB_BUMP=minor|major works the same.
//
// It's run by deploy.yml right after `npm run migrate`, and reads the commit and run number from build-info.json.
// Running it twice for the same commit adds nothing. Set APPLY=0 to print what it would write without writing.
//
//   node scripts/bumpVersion.js                 # what the deploy runs
//   APPLY=0 node scripts/bumpVersion.js         # dry run
//   BUMP=minor node scripts/bumpVersion.js      # a feature release

const path = require("path");
const { connectDB, getPool, sql } = require("../db");

const APPLY = process.env.APPLY !== "0";
const TENANT_ID = Number(process.env.TENANT_ID || 1);

function readBuildInfo() {
  try {
    return require(path.join(__dirname, "..", "build-info.json"));
  } catch {
    return {};
  }
}

// "v4.2" → [4, 2, 0]; anything unreadable counts as 0.0.0.
function parseVersion(v) {
  const parts = String(v || "").replace(/^v/i, "").split(".").map((n) => parseInt(n, 10));
  return [0, 1, 2].map((i) => (Number.isFinite(parts[i]) ? parts[i] : 0));
}

// A part never goes past MAX_PART: 2.4.100 → 2.5.0, and 2.100.100 → 3.0.0.
const MAX_PART = 100;

function bump(v, part = "patch") {
  let [maj, min, pat] = parseVersion(v);
  if (part === "major") return `${maj + 1}.0.0`;
  if (part === "minor") [min, pat] = [min + 1, 0];
  else pat += 1;
  if (pat > MAX_PART) [min, pat] = [min + 1, 0];
  if (min > MAX_PART) [maj, min, pat] = [maj + 1, 0, 0];
  return `${maj}.${min}.${pat}`;
}

// Numeric order, so 1.10.0 sorts after 1.9.0 (a plain string sort puts it first).
function compareVersions(a, b) {
  const x = parseVersion(a), y = parseVersion(b);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
}

// "755-floor-blueprint.sql" → 755; files without a leading number sort first.
const migrationNo = (name) => {
  const m = /^(\d+)/.exec(String(name || ""));
  return m ? Number(m[1]) : -1;
};

async function main() {
  await connectDB();
  const pool = getPool();
  const build = readBuildInfo();
  const commit = build.commit ? String(build.commit).slice(0, 40) : null;
  const runNumber = Number.isFinite(Number(build.runNumber)) ? Number(build.runNumber) : null;

  const hasTable = (await pool.request().query("SELECT OBJECT_ID('dbo.Version') AS id")).recordset[0].id;
  if (!hasTable) {
    console.log("dbo.Version doesn't exist yet; nothing to bump.");
    return;
  }

  const { recordset: rows } = await pool.request().input("t", sql.Int, TENANT_ID).query(`
    SELECT version_id, db_version, application_version, commit_sha, last_migration
    FROM dbo.Version WHERE tenant_id = @t`);
  // The newest row is the highest app version; version_id breaks a tie.
  rows.sort((a, b) => compareVersions(b.application_version, a.application_version) || b.version_id - a.version_id);
  const prev = rows[0] || { db_version: "0.0.0", application_version: "0.0.0", commit_sha: null, last_migration: null };

  if (commit && prev.commit_sha === commit) {
    console.log(`Already recorded for ${commit.slice(0, 9)}: app ${prev.application_version}, db ${prev.db_version}.`);
    return;
  }

  const { recordset: migs } = await pool.request().query("SELECT name FROM dbo.__Migrations");
  const lastMigration = migs.map((m) => m.name).sort((a, b) => migrationNo(a) - migrationNo(b) || a.localeCompare(b)).pop() || null;
  const newMigrations = !prev.last_migration || migrationNo(lastMigration) > migrationNo(prev.last_migration);

  const appVersion = bump(prev.application_version, process.env.BUMP);
  const dbVersion = newMigrations || process.env.DB_BUMP ? bump(prev.db_version, process.env.DB_BUMP) : prev.db_version;

  console.log(`app ${prev.application_version} → ${appVersion}`);
  console.log(`db  ${prev.db_version} → ${dbVersion}${newMigrations ? ` (migrations up to ${lastMigration})` : " (no new migrations)"}`);
  if (!APPLY) {
    console.log("Dry run (APPLY=0): nothing written.");
    return;
  }

  // Production's table still has the pre-June single version_name column (NOT NULL, read by nothing now); it gets
  // the app version so the insert works on both shapes of the table.
  const hasVersionName = (await pool.request().query("SELECT COL_LENGTH('dbo.Version', 'version_name') AS len")).recordset[0].len;
  await pool.request()
    .input("t", sql.Int, TENANT_ID)
    .input("vname", sql.NVarChar(50), appVersion)
    .input("db", sql.NVarChar(50), dbVersion)
    .input("app", sql.NVarChar(50), appVersion)
    .input("commit", sql.NVarChar(40), commit)
    .input("run", sql.Int, runNumber)
    .input("mig", sql.NVarChar(255), lastMigration)
    .query(`INSERT INTO dbo.Version (tenant_id, db_version, application_version, commit_sha, run_number, last_migration${hasVersionName ? ", version_name" : ""})
            VALUES (@t, @db, @app, @commit, @run, @mig${hasVersionName ? ", @vname" : ""})`);
  console.log(`Recorded${runNumber ? ` for run ${runNumber}` : ""}${commit ? ` (${commit.slice(0, 9)})` : ""}.`);
}

if (require.main === module) {
  main()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error("Version bump failed:", err.message);
      process.exit(1);
    });
}

module.exports = { parseVersion, bump, compareVersions };
