#!/usr/bin/env node
// Sends an app's current code straight to the phones that have it (EAS Update): no new APK, nothing to upload.
//
//   node mobile/shared/publish-update.mjs crm "What changed"
//   node mobile/shared/publish-update.mjs crm "What changed" --check     (build and check only, send nothing)
//
// Reaches installed builds with the same `version` in app.json (runtimeVersion policy appVersion). After adding or
// upgrading a native package, raise that version and publish a new APK instead: older builds can't run the new code.
//
// The server address comes from eas.json's production env, as in a real build. `eas update` on its own does not read
// eas.json, and an update without the address would point every phone at itself, so the bundle is checked first.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const fail = (m) => { console.error(m); process.exit(1); };
const checkOnly = process.argv.includes("--check");
const [app, message] = process.argv.slice(2).filter((a) => a !== "--check");
const mobile = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const { apps } = JSON.parse(fs.readFileSync(path.join(mobile, "shared", "apps.json"), "utf8"));
if (!apps.includes(app) || !message) fail(`Usage: node mobile/shared/publish-update.mjs <${apps.join("|")}> "What changed" [--check]`);

const dir = path.join(mobile, app);
const read = (f) => JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
const { version, updates } = read("app.json").expo;
const { channel, env = {} } = read("eas.json").build.production;
if (!updates?.url || !channel) fail(`${app} isn't set up for direct updates (updates.url in app.json, channel in eas.json).`);
const api = env.EXPO_PUBLIC_API_URL;
if (!/^https:\/\//.test(api || "")) fail(`${app}/eas.json has no https EXPO_PUBLIC_API_URL in its production env.`);

// A shell is needed for npx on Windows; every argument that isn't a fixed word is quoted.
const quote = (s) => `"${String(s).replace(/["`$\\%\r\n]/g, "'")}"`;
const run = (cmd) => execFileSync(cmd, { cwd: dir, stdio: "inherit", shell: true, env: { ...process.env, ...env } });

run("npx tsc --noEmit");
fs.rmSync(path.join(dir, "dist"), { recursive: true, force: true });
run("npx expo export --platform android --output-dir dist --clear");
const js = path.join(dir, "dist", "_expo", "static", "js", "android");
if (!fs.readdirSync(js).some((f) => fs.readFileSync(path.join(js, f)).includes(api))) fail(`The bundle doesn't contain ${api}. Nothing was sent.`);
console.log(`\nChecked: ${app} ${version} talks to ${api}.`);
if (checkOnly) process.exit(0);
run(`npx eas-cli update --channel ${channel} --environment production --platform android --skip-bundler --input-dir dist --message ${quote(message)} --non-interactive`);
