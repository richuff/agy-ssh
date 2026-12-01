// Optional suite: install the Linux x64 runtime described in README.md first.
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
const directory = new URL("./", import.meta.url);
const scripts = fs.readdirSync(directory).filter((name) => /^panel-.+\.mjs$/.test(name) || name === "performance-wrapup.mjs").sort();
for (const script of scripts) {
  console.log(`\n=== ${script} ===`);
  const result = spawnSync(process.execPath, [fileURLToPath(new URL(script, directory))], { stdio: "inherit" });
  if (result.error || result.signal || result.status !== 0) {
    console.error(`${script} failed: ${result.error?.message || result.signal || `exit ${result.status}`}`);
    process.exit(result.status || 1);
  }
}
console.log(`\nAll ${scripts.length} browser comparisons passed.`);
