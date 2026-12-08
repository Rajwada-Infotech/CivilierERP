// Type-checks src with tsconfig.strict.json (noImplicitAny) and fails if any error is inside a folder that has
// already been made strict. Add a folder to STRICT once its errors are fixed; never remove one.
//   npm run typecheck:strict
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const STRICT = ["src/api/", "src/hooks/"];

// Runs the project's own TypeScript with this Node, so no shell is needed on any platform.
const tscBin = fileURLToPath(new URL("../node_modules/typescript/bin/tsc", import.meta.url));
const tsc = spawnSync(process.execPath, [tscBin, "--noEmit", "--pretty", "false", "-p", "tsconfig.strict.json"], {
  encoding: "utf8",
});
const toPosix = (line) => line.split("\\").join("/");
const errors = `${tsc.stdout}${tsc.stderr}`
  .split(/\r?\n/)
  .map(toPosix)
  .filter((l) => /^src\/.+\(\d+,\d+\): error TS\d+/.test(l));
const enforced = errors.filter((l) => STRICT.some((dir) => l.startsWith(dir)));

console.log(`noImplicitAny: ${errors.length} error(s) in src, ${enforced.length} in the strict folders (${STRICT.join(", ")}).`);
if (enforced.length) {
  for (const l of enforced) console.log(l);
  console.log("Give these an explicit type: the strict folders must stay free of implicit any.");
  process.exit(1);
}
