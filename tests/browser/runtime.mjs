// Optional Linux x64 Chromium runtime shared by the mocked-API browser checks.
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { brotliDecompressSync } from "node:zlib";
export async function launchBrowser() {
  const require = createRequire(resolve(".cache/perf/package.json"));
  const { chromium } = require("playwright-core");
  const binary = require("@sparticuz/chromium").default;
  const libs = fs.mkdtempSync(join(tmpdir(), "agy-panel-libs-"));
  try {
    // Minimal Linux images may lack NSS/NSPR. Use the libraries bundled in npm.
    const bundled = resolve(dirname(require.resolve("@sparticuz/chromium")), "../bin/al2023.tar.br");
    fs.writeFileSync(join(libs, "libs.tar"), brotliDecompressSync(fs.readFileSync(bundled)));
    execFileSync("tar", ["-xf", join(libs, "libs.tar"), "-C", libs]);
    const browser = await chromium.launch({ executablePath: await binary.executablePath(), args: binary.args, headless: true,
      env: { ...process.env, LD_LIBRARY_PATH: [join(libs, "lib"), process.env.LD_LIBRARY_PATH].filter(Boolean).join(":") } });
    return { browser, async close() {
      try { await browser.close(); } finally { fs.rmSync(libs, { recursive: true, force: true }); }
    } };
  } catch (err) {
    fs.rmSync(libs, { recursive: true, force: true });
    throw err;
  }
}
