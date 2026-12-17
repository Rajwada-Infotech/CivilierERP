// Migration numbers are shared across modules, and umzug tracks files by name, so two files with the same number
// both run — but in an order nobody chose, and two developers picking "the next number" for different modules
// collide without noticing. 254 numbers up to 749 were already used twice before this check existed; from 750 on
// every number must be unique. `npm run migrate:next` prints the next free one. When two branches took the same
// number, renumber the later one by changing only its number: migrate.js moves the history row of a renumbered file
// (same name after the number) to the new name, so databases that already ran it do not run it again.
const fs = require("fs");
const path = require("path");

const LAST_SHARED = 749;

const files = fs.readdirSync(path.join(__dirname, "..", "migrations"), { recursive: true })
  .map(String)
  .filter((f) => f.toLowerCase().endsWith(".sql"))
  .map((f) => path.basename(f));

describe("migration numbers", () => {
  test(`each number after ${LAST_SHARED} belongs to one file`, () => {
    const byNum = {};
    for (const f of files) {
      const n = parseInt(f, 10);
      if (Number.isFinite(n) && n > LAST_SHARED) (byNum[n] ||= []).push(f);
    }
    const clashes = Object.entries(byNum).filter(([, v]) => v.length > 1).map(([n, v]) => `${n}: ${v.join(", ")}`);
    expect(clashes).toEqual([]);
  });

  test("migration file names are unique across folders (umzug tracks them by name alone)", () => {
    const seen = new Set();
    const dupes = files.filter((f) => (seen.has(f) ? true : (seen.add(f), false)));
    expect(dupes).toEqual([]);
  });
});
