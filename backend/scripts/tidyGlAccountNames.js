// Tidies the casing of General Ledger account names (Account Head Master, LHeadType = 'GL'):
//   "PROVISION FOR PENDING GRN A/C" → "Provision for Pending GRN A/c", "LABOUR CONSTRUCTION" → "Labour Construction".
//
// Only names written all in capitals or all in small letters are recased; a name that already mixes them
// ("Sales - ABC TEST COMPANY", "Inter-Company Stock Transfer - Rajwada") was typed that way on purpose and is left.
// The words stay the same — only their capitals change — because postings find some system accounts by name
// (services/generalLedger.js GL_ACCOUNTS), and the database compares names without regard to case; the script checks
// that before writing. RENAMES below is for names whose words are wrong too (spelling): add to it after the dry run.
//
// Dry run unless APPLY=1.
//   node scripts/tidyGlAccountNames.js
//   APPLY=1 node scripts/tidyGlAccountNames.js
// Script Console: paste as is (it runs in the backend folder); set APPLY = 1 to write.

const { connectDB, getPool, closeDB, sql } = require(require("fs").existsSync(__dirname + "/../db.js") ? "../db" : "./db");

const APPLY = process.env.APPLY === "1";

// Exact current name → new name, for names whose words need fixing, not just their capitals. Applied first.
const RENAMES = {
  "salary&weges": "Salary & Wages",
  "taxpayable": "Tax Payable",
  "CABIN CONTAINAR": "Cabin Container",
};

// Kept in capitals wherever they appear.
const ACRONYMS = new Set(["GST", "IGST", "CGST", "SGST", "UTGST", "TDS", "TCS", "ITC", "GRN", "PGRN", "PO", "WO", "CRM", "HSN", "SAC", "PF", "EPF", "ESI", "ESIC", "PT", "LLP", "HUF", "NEFT", "RTGS", "UPI", "EMI", "AMC", "FD", "RD", "CC", "OD", "SA", "HR", "IT", "VAT", "MAT", "DG", "RMC", "PPC", "OPC", "MS", "GI", "PVC", "CPVC", "HDPE", "ABC", "RERA"]);
// Written small, except as the first word.
const SMALL = new Set(["a", "an", "and", "as", "at", "by", "for", "from", "in", "of", "on", "or", "the", "to", "with"]);

function recaseWord(word, isFirst) {
  // Keep punctuation around the word (brackets, dashes), recase the letters inside.
  return word.replace(/[A-Za-z][A-Za-z0-9]*(?:\/[A-Za-z]+)?/g, (w) => {
    const up = w.toUpperCase();
    if (up === "A/C") return "A/c";
    if (/^\d/.test(w)) return w;
    if (ACRONYMS.has(up)) return up;
    if (/^[A-Z]+\d+[A-Z]*$/i.test(w)) return up; // section codes like 194C
    const low = w.toLowerCase();
    if (!isFirst && SMALL.has(low)) return low;
    return low.charAt(0).toUpperCase() + low.slice(1);
  });
}

function tidy(name) {
  const trimmed = name.replace(/\s+/g, " ").trim();
  if (Object.hasOwn(RENAMES, trimmed)) return RENAMES[trimmed];
  const letters = trimmed.replace(/[^A-Za-z]/g, "");
  const allUpper = letters && letters === letters.toUpperCase();
  const allLower = letters && letters === letters.toLowerCase();
  if (!allUpper && !allLower) return trimmed; // already mixed: typed that way on purpose
  const spaced = trimmed.replace(/\s*&\s*/g, " & ");
  return spaced.split(" ").map((w, i) => recaseWord(w, i === 0)).join(" ");
}

async function main() {
  await connectDB();
  const pool = getPool();

  const coll = (await pool.request().query(`
    SELECT collation_name AS c FROM sys.columns WHERE object_id = OBJECT_ID('dbo.AccountHeadMaster') AND name = 'LHeadName'
  `)).recordset[0]?.c || "";
  const caseInsensitive = /_CI_/i.test(coll);
  console.log(`LHeadName collation: ${coll || "unknown"} (${caseInsensitive ? "ignores case" : "CASE-SENSITIVE"})`);

  const rows = (await pool.request().query(`
    SELECT LHeadId, LHeadName, LHeadCode, IsSystemGenerated
    FROM dbo.AccountHeadMaster WHERE LHeadType = 'GL' ORDER BY LHeadName
  `)).recordset;
  const taken = new Map(rows.map((r) => [r.LHeadName.toLowerCase(), r.LHeadId]));

  const changes = [];
  for (const r of rows) {
    const next = tidy(r.LHeadName);
    if (next === r.LHeadName) continue;
    const clash = taken.get(next.toLowerCase());
    if (clash != null && clash !== r.LHeadId) {
      console.log(`  skip  #${r.LHeadId} "${r.LHeadName}" → "${next}": another account (#${clash}) already has that name`);
      continue;
    }
    // A reworded system account would no longer be found by name; only its capitals may change.
    if (r.IsSystemGenerated && next.toLowerCase() !== r.LHeadName.toLowerCase()) {
      console.log(`  skip  #${r.LHeadId} "${r.LHeadName}" → "${next}": system account, only capitals may change`);
      continue;
    }
    changes.push({ ...r, next });
  }

  console.log(`\n${APPLY ? "APPLY" : "DRY RUN"}: ${rows.length} GL account(s), ${changes.length} to rename.\n`);
  for (const c of changes) console.log(`  #${c.LHeadId}${c.IsSystemGenerated ? " (system)" : ""}  "${c.LHeadName}" → "${c.next}"`);

  if (!APPLY) { console.log("\nNothing written. Run again with APPLY=1 to write."); return; }
  if (!caseInsensitive && changes.some((c) => c.IsSystemGenerated)) {
    console.log("\nNot written: the name column is case-sensitive, so recasing a system account would stop postings finding it.");
    return;
  }

  const tx = pool.transaction();
  await tx.begin();
  try {
    for (const c of changes) {
      await tx.request().input("id", sql.Int, c.LHeadId).input("n", sql.VarChar(200), c.next)
        .query("UPDATE dbo.AccountHeadMaster SET LHeadName = @n WHERE LHeadId = @id");
    }
    await tx.commit();
  } catch (e) {
    await tx.rollback();
    throw e;
  }
  // Drop the cached account lists so the new names show at once (no-op if Redis is down; the cache then expires).
  try {
    const { bumpCacheVersion } = require(require("fs").existsSync(__dirname + "/../redis.js") ? "../redis" : "./redis");
    await bumpCacheVersion("account-head-master");
  } catch { /* the cache expires on its own */ }
  console.log(`\n${changes.length} name(s) written.`);
}

main()
  .catch((e) => { console.error(e); process.exitCode = 1; })
  .finally(() => closeDB().catch(() => {}));
