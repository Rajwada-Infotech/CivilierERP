#!/usr/bin/env node
// The mobile apps' common foundation (sign-in storage, the request helper, the API address, the query client …) lives
// once, in mobile/shared/src. Each app keeps a copy at the same path under its own src/, so its imports, Metro,
// TypeScript and EAS set-up stay exactly as they are; this script writes those copies.
//
//   node mobile/shared/sync.mjs           write every app's copy from mobile/shared/src
//   node mobile/shared/sync.mjs --check   change nothing; exit 1 if any copy differs (CI runs this)
//
// Edit only the file in mobile/shared/src. A copy edited inside an app is overwritten by the next sync, and fails CI.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const mobile = path.dirname(here);
const srcDir = path.join(here, "src");
const { apps, only = {} } = JSON.parse(fs.readFileSync(path.join(here, "apps.json"), "utf8"));
const check = process.argv.includes("--check");

const files = (dir, base = "") =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? files(path.join(dir, e.name), path.posix.join(base, e.name)) : [path.posix.join(base, e.name)],
  );
// Line endings follow the checkout (Windows clones get CRLF), so they are not a difference.
const norm = (s) => s.replace(/\r\n/g, "\n");

const stale = [];
let written = 0;
for (const rel of files(srcDir)) {
  const body = norm(fs.readFileSync(path.join(srcDir, rel), "utf8"));
  for (const app of only[rel] ?? apps) {
    const target = path.join(mobile, app, "src", rel);
    const current = fs.existsSync(target) ? norm(fs.readFileSync(target, "utf8")) : null;
    if (current === body) continue;
    if (check) stale.push(`${app}/src/${rel}`);
    else {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, body);
      written++;
    }
  }
}

if (check) {
  if (stale.length) {
    console.error(`These mobile files differ from mobile/shared/src (edit the shared file, then run node mobile/shared/sync.mjs):\n  ${stale.join("\n  ")}`);
    process.exit(1);
  }
  console.log("Mobile shared files: every app's copy matches mobile/shared/src.");
} else {
  console.log(written ? `Mobile shared files: ${written} copy(ies) written.` : "Mobile shared files: already in step.");
}
