"use strict";

/**
 * backend/baseline/snapshot.js
 *
 * Writes the baseline snapshot that `node migrate.js init` builds a fresh database from, so a new environment
 * does not have to replay every migration (the early ones expect tables that existed before migrations did, so
 * replaying them on an empty database does not work anyway).
 *
 *   node baseline/snapshot.js
 *
 * Reads the database in backend/.env — use one that has every migration applied and nothing else changed by
 * hand. Read-only. Writes backend/baseline/snapshot/:
 *   1-schema.sql        tables (columns, defaults, keys, checks, indexes), views, functions, procedures
 *   2-data.sql          rows of the tables listed in reference-data.json
 *   3-foreign-keys.sql
 *   4-triggers.sql
 *   migrations.json     the migration files this snapshot already contains; init marks them applied
 *
 * Existing databases never use the snapshot: they keep running `node migrate.js up`.
 */

require("../config/env").loadEnv();
const fs = require("fs");
const path = require("path");
const sql = require("mssql");

const OUT = path.join(__dirname, "snapshot");
const MIGRATIONS_DIR = path.join(__dirname, "..", "migrations");
const REFERENCE = require("./reference-data.json").tables;
const ROWS_PER_INSERT = 100;
const SYSTEM_USER_ID = 1;

const q = (n) => `[${String(n).replace(/]/g, "]]")}]`;
const GO = "\nGO\n";

function typeSql(c) {
  const t = c.type_name;
  if (["varchar", "char", "varbinary", "binary"].includes(t)) return `${t}(${c.max_length === -1 ? "max" : c.max_length})`;
  if (["nvarchar", "nchar"].includes(t)) return `${t}(${c.max_length === -1 ? "max" : c.max_length / 2})`;
  if (["decimal", "numeric"].includes(t)) return `${t}(${c.precision},${c.scale})`;
  if (["datetime2", "time", "datetimeoffset"].includes(t)) return `${t}(${c.scale})`;
  return t;
}

const pad = (n, w = 2) => String(n).padStart(w, "0");
// Dates come back from mssql as JS Dates read in UTC (useUTC default), so print them back in UTC.
const isoDate = (d) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
const isoTime = (d) => `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}.${pad(d.getUTCMilliseconds(), 3)}`;

function literal(v, type) {
  if (v === null || v === undefined) return "NULL";
  if (Buffer.isBuffer(v)) return v.length ? `0x${v.toString("hex")}` : "0x";
  if (v instanceof Date) {
    if (type === "date") return `'${isoDate(v)}'`;
    if (type === "time") return `'${isoTime(v)}'`;
    return `'${isoDate(v)}T${isoTime(v)}'`;
  }
  if (typeof v === "boolean") return v ? "1" : "0";
  if (typeof v === "number" || typeof v === "bigint") return String(v);
  const s = String(v).replace(/'/g, "''");
  return ["varchar", "char", "text"].includes(type) ? `'${s}'` : `N'${s}'`;
}

function discoverMigrations() {
  return fs.readdirSync(MIGRATIONS_DIR, { recursive: true })
    .map((p) => String(p).replace(/\\/g, "/"))
    .filter((p) => p.toLowerCase().endsWith(".sql"))
    .sort()
    .map((p) => path.posix.basename(p));
}

(async () => {
  const pool = await sql.connect({
    server: process.env.DB_SERVER, database: process.env.DB_NAME,
    user: process.env.DB_USER, password: process.env.DB_PASSWORD,
    port: parseInt(process.env.DB_PORT || "1433", 10),
    options: { encrypt: process.env.DB_ENCRYPT === "true", trustServerCertificate: true },
    requestTimeout: 300000,
  });
  const r = async (s) => (await pool.request().query(s)).recordset;

  const schemas = await r(`SELECT name FROM sys.schemas WHERE schema_id > 4 AND schema_id < 16384`);
  const tables = await r(`
    SELECT t.object_id, s.name sch, t.name FROM sys.tables t JOIN sys.schemas s ON s.schema_id = t.schema_id
    WHERE t.is_ms_shipped = 0 AND NOT (s.name = 'dbo' AND t.name = '__Migrations') ORDER BY s.name, t.name`);
  const cols = await r(`
    SELECT c.object_id, c.column_id, c.name, ty.name type_name, c.max_length, c.precision, c.scale, c.is_nullable,
           c.is_identity, c.is_computed, cc.definition comp_def, cc.is_persisted, ic.seed_value, ic.increment_value,
           dc.name df_name, dc.definition df_def
    FROM sys.columns c JOIN sys.types ty ON ty.user_type_id = c.user_type_id
    LEFT JOIN sys.computed_columns cc ON cc.object_id = c.object_id AND cc.column_id = c.column_id
    LEFT JOIN sys.identity_columns ic ON ic.object_id = c.object_id AND ic.column_id = c.column_id
    LEFT JOIN sys.default_constraints dc ON dc.parent_object_id = c.object_id AND dc.parent_column_id = c.column_id
    ORDER BY c.object_id, c.column_id`);
  const idx = await r(`
    SELECT i.object_id, i.index_id, i.name, i.type_desc, i.is_unique, i.is_primary_key, i.is_unique_constraint,
           i.filter_definition, ic.key_ordinal, ic.is_descending_key, ic.is_included_column, c.name col
    FROM sys.indexes i JOIN sys.index_columns ic ON ic.object_id = i.object_id AND ic.index_id = i.index_id
    JOIN sys.columns c ON c.object_id = ic.object_id AND c.column_id = ic.column_id
    WHERE i.type IN (1, 2) AND i.object_id IN (SELECT object_id FROM sys.tables WHERE is_ms_shipped = 0)
    ORDER BY i.object_id, i.index_id, ic.is_included_column, ic.key_ordinal, ic.index_column_id`);
  const checks = await r(`SELECT parent_object_id oid, name, definition, is_disabled FROM sys.check_constraints ORDER BY name`);
  const fks = await r(`
    SELECT fk.name, ps.name psch, pt.name ptab, rs.name rsch, rt.name rtab, fk.delete_referential_action da,
           fk.update_referential_action ua, fk.is_disabled, fk.is_not_trusted, pc.name pcol, rc.name rcol
    FROM sys.foreign_keys fk
    JOIN sys.foreign_key_columns fkc ON fkc.constraint_object_id = fk.object_id
    JOIN sys.tables pt ON pt.object_id = fk.parent_object_id JOIN sys.schemas ps ON ps.schema_id = pt.schema_id
    JOIN sys.tables rt ON rt.object_id = fk.referenced_object_id JOIN sys.schemas rs ON rs.schema_id = rt.schema_id
    JOIN sys.columns pc ON pc.object_id = fkc.parent_object_id AND pc.column_id = fkc.parent_column_id
    JOIN sys.columns rc ON rc.object_id = fkc.referenced_object_id AND rc.column_id = fkc.referenced_column_id
    ORDER BY fk.name, fkc.constraint_column_id`);
  const mods = await r(`
    SELECT s.name sch, o.name, o.type, m.definition, OBJECTPROPERTY(o.object_id, 'ExecIsTriggerDisabled') trg_disabled,
           ps.name parent_sch, po.name parent_name
    FROM sys.sql_modules m JOIN sys.objects o ON o.object_id = m.object_id JOIN sys.schemas s ON s.schema_id = o.schema_id
    LEFT JOIN sys.objects po ON po.object_id = o.parent_object_id LEFT JOIN sys.schemas ps ON ps.schema_id = po.schema_id
    WHERE o.is_ms_shipped = 0 AND o.type IN ('V', 'P', 'FN', 'IF', 'TF', 'TR') ORDER BY o.type, s.name, o.name`);

  const byKey = (arr, k) => arr.reduce((m, x) => ((m[x[k]] ||= []).push(x), m), {});
  const colsBy = byKey(cols, "object_id"), idxBy = byKey(idx, "object_id"), chkBy = byKey(checks, "oid");
  const tableByName = new Map(tables.map((t) => [`${t.sch}.${t.name}`.toLowerCase(), t]));

  // 1 — schema: one statement per GO batch, so init can retry anything that depends on a later object.
  const schemaParts = schemas.map((s) => `CREATE SCHEMA ${q(s.name)};`);
  for (const t of tables) {
    const lines = [];
    for (const c of colsBy[t.object_id] || []) {
      if (c.is_computed) { lines.push(`  ${q(c.name)} AS ${c.comp_def}${c.is_persisted ? " PERSISTED" : ""}`); continue; }
      let l = `  ${q(c.name)} ${typeSql(c)}`;
      if (c.is_identity) l += ` IDENTITY(${c.seed_value},${c.increment_value})`;
      if (c.df_name) l += ` CONSTRAINT ${q(c.df_name)} DEFAULT ${c.df_def}`;
      l += c.is_nullable ? " NULL" : " NOT NULL";
      lines.push(l);
    }
    const after = [];
    for (const rows of Object.values(byKey(idxBy[t.object_id] || [], "index_id"))) {
      const f = rows[0];
      const key = rows.filter((x) => !x.is_included_column).map((x) => `${q(x.col)}${x.is_descending_key ? " DESC" : ""}`).join(", ");
      const inc = rows.filter((x) => x.is_included_column).map((x) => q(x.col)).join(", ");
      const clus = f.type_desc === "CLUSTERED" ? "CLUSTERED" : "NONCLUSTERED";
      if (f.is_primary_key) lines.push(`  CONSTRAINT ${q(f.name)} PRIMARY KEY ${clus} (${key})`);
      else if (f.is_unique_constraint) lines.push(`  CONSTRAINT ${q(f.name)} UNIQUE ${clus} (${key})`);
      else after.push(`CREATE ${f.is_unique ? "UNIQUE " : ""}${clus} INDEX ${q(f.name)} ON ${q(t.sch)}.${q(t.name)} (${key})${inc ? ` INCLUDE (${inc})` : ""}${f.filter_definition ? ` WHERE ${f.filter_definition}` : ""};`);
    }
    for (const c of chkBy[t.object_id] || []) {
      lines.push(`  CONSTRAINT ${q(c.name)} CHECK ${c.definition}`);
      if (c.is_disabled) after.push(`ALTER TABLE ${q(t.sch)}.${q(t.name)} NOCHECK CONSTRAINT ${q(c.name)};`);
    }
    schemaParts.push(`CREATE TABLE ${q(t.sch)}.${q(t.name)} (\n${lines.join(",\n")}\n);`, ...after);
  }
  for (const m of mods.filter((x) => x.type !== "TR")) schemaParts.push(m.definition);

  // 2 — reference data. Computed columns are left out; identity values are kept so references between rows hold.
  const loaded = [];
  for (const ref of REFERENCE) {
    const [sch, name] = ref.table.includes(".") ? ref.table.split(".") : ["dbo", ref.table];
    const t = tableByName.get(`${sch}.${name}`.toLowerCase());
    if (!t) throw new Error(`reference-data.json: no table ${ref.table}`);
    const tcols = (colsBy[t.object_id] || []).filter((c) => !c.is_computed && !["timestamp", "rowversion"].includes(c.type_name));
    const pk = (idxBy[t.object_id] || []).filter((x) => x.is_primary_key && !x.is_included_column).map((x) => q(x.col));
    const rows = await r(`SELECT ${tcols.map((c) => q(c.name)).join(", ")} FROM ${q(t.sch)}.${q(t.name)}${ref.where ? ` WHERE ${ref.where}` : ""}${pk.length ? ` ORDER BY ${pk.join(", ")}` : ""}`);
    loaded.push({ ref, t, tcols, rows });
  }

  // A reference row can point at a row the snapshot leaves out (CreatedBy -> a user, a ledger head outside the
  // filter). Such a pointer is set to NULL so the foreign key still holds; a NOT NULL one stops the snapshot.
  const loadedBy = new Map(loaded.map((x) => [`${x.t.sch}.${x.t.name}`.toLowerCase(), x]));
  const cleared = {};
  // NOT NULL pointers at users (CreatedBy and the like) go to one placeholder user instead of real people.
  let systemUserUsed = false;
  for (const rows of Object.values(byKey(fks, "name"))) {
    const f = rows[0];
    const from = loadedBy.get(`${f.psch}.${f.ptab}`.toLowerCase());
    if (!from || f.is_disabled || f.is_not_trusted) continue;
    if (rows.length > 1) throw new Error(`Multi-column foreign key ${f.name} on reference table ${f.ptab} is not supported`);
    const to = loadedBy.get(`${f.rsch}.${f.rtab}`.toLowerCase());
    const keep = new Set(to ? to.rows.map((x) => String(x[f.rcol])) : []);
    const col = from.tcols.find((c) => c.name === f.pcol);
    let n = 0;
    for (const row of from.rows) {
      if (row[f.pcol] === null || keep.has(String(row[f.pcol]))) continue;
      if (!col.is_nullable && f.rsch === "dbo" && f.rtab.toLowerCase() === "users" && f.rcol === "id") {
        row[f.pcol] = SYSTEM_USER_ID;
        systemUserUsed = true;
        n++;
        continue;
      }
      if (!col.is_nullable) throw new Error(`${f.ptab}.${f.pcol} points at ${f.rtab} rows outside the snapshot and cannot be NULL; add ${f.rtab} to reference-data.json or filter ${f.ptab}`);
      row[f.pcol] = null;
      n++;
    }
    if (n) cleared[`${f.ptab}.${f.pcol}`] = n;
  }

  const dataParts = [];
  const counts = {};
  for (const { ref, t, tcols, rows } of loaded) {
    counts[`${t.sch}.${t.name}`] = rows.length;
    if (!rows.length) continue;
    const hasIdentity = tcols.some((c) => c.is_identity);
    const colList = tcols.map((c) => q(c.name)).join(", ");
    const stmts = [];
    for (let i = 0; i < rows.length; i += ROWS_PER_INSERT) {
      const values = rows.slice(i, i + ROWS_PER_INSERT).map((row) => `  (${tcols.map((c) => literal(row[c.name], c.type_name)).join(", ")})`);
      stmts.push(`INSERT INTO ${q(t.sch)}.${q(t.name)} (${colList}) VALUES\n${values.join(",\n")};`);
    }
    const on = hasIdentity ? `SET IDENTITY_INSERT ${q(t.sch)}.${q(t.name)} ON;\n` : "";
    const off = hasIdentity ? `\nSET IDENTITY_INSERT ${q(t.sch)}.${q(t.name)} OFF;` : "";
    dataParts.push(`-- ${t.sch}.${t.name}: ${rows.length} row(s)${ref.where ? ` where ${ref.where}` : ""}\n${on}${stmts.join("\n")}${off}`);
  }

  // After the data, so the Role rows it looks up are already there.
  if (systemUserUsed) {
    // Cannot sign in: discontinued, and its password is not a bcrypt hash. Init adds the real first admin.
    dataParts.push(`-- placeholder owner for reference rows whose creator is required
SET IDENTITY_INSERT [dbo].[users] ON;
INSERT INTO [dbo].[users] ([id], [name], [email], [password], [RoleId], [discontinue])
SELECT ${SYSTEM_USER_ID}, N'System', N'system@baseline.invalid', N'!', RId, 1 FROM [dbo].[Role] WHERE RName = N'super_admin';
SET IDENTITY_INSERT [dbo].[users] OFF;`);
  }

  // 3 — foreign keys, added after the data so row order does not matter. Disabled / untrusted ones stay that way.
  const act = ["NO ACTION", "CASCADE", "SET NULL", "SET DEFAULT"];
  const fkParts = Object.values(byKey(fks, "name")).map((rows) => {
    const f = rows[0];
    const tbl = `${q(f.psch)}.${q(f.ptab)}`;
    let s = `ALTER TABLE ${tbl} WITH ${f.is_not_trusted ? "NOCHECK" : "CHECK"} ADD CONSTRAINT ${q(f.name)} FOREIGN KEY (${rows.map((x) => q(x.pcol)).join(", ")}) REFERENCES ${q(f.rsch)}.${q(f.rtab)} (${rows.map((x) => q(x.rcol)).join(", ")}) ON DELETE ${act[f.da]} ON UPDATE ${act[f.ua]};`;
    if (f.is_disabled) s += `\nALTER TABLE ${tbl} NOCHECK CONSTRAINT ${q(f.name)};`;
    return s;
  });

  // 4 — triggers last, so loading the reference data does not fire them.
  const trgParts = [];
  for (const m of mods.filter((x) => x.type === "TR")) {
    trgParts.push(m.definition);
    if (m.trg_disabled) trgParts.push(`DISABLE TRIGGER ${q(m.sch)}.${q(m.name)} ON ${q(m.parent_sch)}.${q(m.parent_name)};`);
  }

  // Migrations the snapshot contains: the files on disk this database has run. Any other file stays pending and
  // runs after init, the same as on any database.
  const applied = new Set((await r(`SELECT name FROM dbo.__Migrations`)).map((x) => x.name));
  const files = discoverMigrations();
  const contained = files.filter((f) => applied.has(f));
  const pending = files.filter((f) => !applied.has(f));

  // apply.js splits batches on exactly a GO line, so view, function and trigger text is stored byte for byte.
  // The header is a batch of its own for the same reason.
  const header = (what) => `-- Baseline snapshot: ${what}. Generated by baseline/snapshot.js — do not edit by hand.${GO}`;
  const join = (parts) => parts.join(GO) + GO;
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, "1-schema.sql"), header("tables, views, functions, procedures") + join(schemaParts));
  fs.writeFileSync(path.join(OUT, "2-data.sql"), header("reference data (see reference-data.json)") + join(dataParts));
  fs.writeFileSync(path.join(OUT, "3-foreign-keys.sql"), header("foreign keys") + join(fkParts));
  fs.writeFileSync(path.join(OUT, "4-triggers.sql"), header("triggers") + join(trgParts));
  fs.writeFileSync(path.join(OUT, "migrations.json"), JSON.stringify({
    generatedAt: new Date().toISOString().slice(0, 10),
    collation: (await r("SELECT CONVERT(nvarchar(128), DATABASEPROPERTYEX(DB_NAME(), 'Collation')) AS c"))[0].c,
    tables: tables.length,
    modules: mods.length,
    foreignKeys: fkParts.length,
    referenceRows: counts,
    pointersCleared: cleared,
    migrations: contained,
  }, null, 2) + "\n");

  console.log(JSON.stringify({ tables: tables.length, modules: mods.length, foreignKeys: fkParts.length, referenceTables: Object.keys(counts).length, pointersCleared: cleared, migrationsContained: contained.length, notInSnapshot: pending }));
  await pool.close();
})().catch((e) => { console.error(e.message); process.exit(1); });
