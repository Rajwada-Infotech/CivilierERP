// The committed baseline snapshot (backend/baseline) must stay consistent with the migrations folder and with
// reference-data.json; `node migrate.js init` builds new databases from it.
const fs = require("fs");
const path = require("path");
const { batches } = require("../baseline/apply");

const BASE = path.join(__dirname, "..", "baseline");
const manifest = JSON.parse(fs.readFileSync(path.join(BASE, "snapshot", "migrations.json"), "utf8"));
const onDisk = new Set(
  fs.readdirSync(path.join(__dirname, "..", "migrations"), { recursive: true })
    .map(String)
    .filter((f) => f.toLowerCase().endsWith(".sql"))
    .map((f) => path.basename(f)),
);

describe("baseline snapshot", () => {
  test("every migration it records as applied still exists (renamed or deleted ones need a fresh snapshot)", () => {
    const missing = manifest.migrations.filter((m) => !onDisk.has(m));
    expect(missing).toEqual([]);
  });

  test("records a collation and some migrations", () => {
    expect(manifest.collation).toMatch(/^[A-Za-z0-9_]+$/);
    expect(manifest.migrations.length).toBeGreaterThan(0);
  });

  test("has a CREATE TABLE and rows for every table in reference-data.json", () => {
    const schema = fs.readFileSync(path.join(BASE, "snapshot", "1-schema.sql"), "utf8");
    const { tables } = require("../baseline/reference-data.json");
    for (const { table } of tables) {
      const [sch, name] = table.split(".");
      expect(schema).toContain(`CREATE TABLE [${sch}].[${name}] (`);
      expect(Object.keys(manifest.referenceRows)).toContain(`${sch}.${name}`);
    }
  });

  test("every data batch that turns IDENTITY_INSERT on turns it off again", () => {
    for (const b of batches("2-data.sql")) {
      const on = (b.match(/IDENTITY_INSERT \S+ ON;/g) || []).length;
      const off = (b.match(/IDENTITY_INSERT \S+ OFF;/g) || []).length;
      expect(off).toBe(on);
    }
  });

  test("the header comment is not run as a batch", () => {
    for (const f of ["1-schema.sql", "2-data.sql", "3-foreign-keys.sql", "4-triggers.sql"]) {
      expect(batches(f)[0]).not.toMatch(/^-- Baseline snapshot/);
    }
  });
});
