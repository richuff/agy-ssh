// Optional real-Chromium smoke/operation-count benchmark. No SSH or Antigravity required.
// npm install --prefix .cache/perf --no-save --package-lock=false playwright-core@1.65.1 @sparticuz/chromium@158.0.0
// node tests/browser/panel-performance.mjs [baseline-git-ref]
import assert from "node:assert/strict";
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { brotliDecompressSync } from "node:zlib";
const require = createRequire(resolve(".cache/perf/package.json"));
const { chromium } = require("playwright-core");
const binary = require("@sparticuz/chromium").default;
// The npm binary includes NSS/NSPR libraries; minimal Linux images may lack them.
const libs = fs.mkdtempSync(join(tmpdir(), "agy-panel-libs-"));
const bundledLibs = resolve(dirname(require.resolve("@sparticuz/chromium")), "../bin/al2023.tar.br");
fs.writeFileSync(join(libs, "libs.tar"), brotliDecompressSync(fs.readFileSync(bundledLibs)));
execFileSync("tar", ["-xf", join(libs, "libs.tar"), "-C", libs]);
const browser = await chromium.launch({ executablePath: await binary.executablePath(), args: binary.args, headless: true,
  env: { ...process.env, LD_LIBRARY_PATH: [join(libs, "lib"), process.env.LD_LIBRARY_PATH].filter(Boolean).join(":") } });
async function measure(source) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const errors = [];
  page.on("pageerror", (err) => errors.push(err.message));
  await page.route("http://panel.test/**", (route) => route.fulfill({ contentType: "text/html", body: '<html><head></head><body><nav data-testid="sidebar-navigation-items"><a href="/customizations">Customizations</a></nav></body></html>' }));
  await page.goto("http://panel.test/");
  await page.evaluate(() => {
    window.mockLogs = [];
    window.fetch = async () => ({ json: async () => ({ ok: true, logs: window.mockLogs, cursor: "bench:100", user: "user", host: "host", cwd: "~", path: "~", items: [] }) });
  });
  // Test-only hooks added to an in-memory copy, never to the shipped panel.
  source = source.replace("function renderLogEntry(entry) {", "function renderLogEntry(entry) { window.__renderCalls = (window.__renderCalls || 0) + 1;");
  source = source.replace('  return "injected";', `
    window.perf = { syncTerminalLogs, updateInputPrompt, loadRemoteFiles, root, out, panel,
      setLimit(value) { maxTerminalLogs = value; },
      start() { current = { name: "bench", hostname: "host", user: "user" }; servers = [current]; serviceAvailable = true; filesOpen = false; panel.showModal(); } };
    return "injected";`);
  await page.addScriptTag({ content: source });
  const result = await page.evaluate(async () => {
    const p = window.perf;
    p.start();
    await p.syncTerminalLogs(true);
    const counts = { promptWrites: 0, logCommits: 0, scrollReads: 0, directoryRequests: 0, resizeWrites: 0 };
    const prompt = p.root.querySelector("[data-prompt]");
    let promptWrites = 0;
    const descriptor = Object.getOwnPropertyDescriptor(Element.prototype, "innerHTML");
    Object.defineProperty(prompt, "innerHTML", { get() { return descriptor.get.call(this); }, set(value) { promptWrites++; descriptor.set.call(this, value); } });
    for (let i = 0; i < 100; i++) p.updateInputPrompt("user", "host", "~");
    counts.promptWrites = promptWrites;
    for (const name of ["append", "appendChild"]) {
      const original = p.out[name].bind(p.out);
      p.out[name] = (...args) => { counts.logCommits++; return original(...args); };
    }
    for (const name of ["scrollHeight", "clientHeight"]) {
      const original = Object.getOwnPropertyDescriptor(Element.prototype, name);
      Object.defineProperty(p.out, name, { get() { counts.scrollReads++; return original.get.call(this); } });
    }
    window.mockLogs = Array.from({ length: 100 }, (_, i) => ({ id: String(i), command: `echo ${i}`, stdout: "hello\n".repeat(3) }));
    const start = performance.now();
    await p.syncTerminalLogs();
    counts.logBatchMs = +(performance.now() - start).toFixed(2);
    counts.renderedEntries = p.out.querySelectorAll(".as-log-entry").length;
    const reads = counts.scrollReads;
    window.mockLogs = [];
    await p.syncTerminalLogs();
    counts.emptyPollScrollReads = counts.scrollReads - reads;
    const fetch = window.fetch;
    window.fetch = async (...args) => { counts.directoryRequests++; return fetch(...args); };
    await Promise.all(Array.from({ length: 10 }, () => p.loadRemoteFiles("~")));
    window.fetch = fetch;
    // Backend permits up to 500 retained entries; a user can choose a UI limit of 10.
    // ANSI-rich output exercises work that used to be constructed only to be removed.
    p.setLimit(10);
    window.mockLogs = Array.from({ length: 500 }, (_, i) => ({ id: `burst-${i}`, command: `echo ${i}`,
      stdout: "\u001b[32mhello\u001b[0m\n".repeat(100) }));
    window.__renderCalls = 0;
    const logCommits = counts.logCommits;
    const burstStart = performance.now();
    await p.syncTerminalLogs(true);
    counts.burstMs = +(performance.now() - burstStart).toFixed(2);
    counts.burstRenderCalls = window.__renderCalls;
    counts.burstCommits = counts.logCommits - logCommits;
    counts.logCommits = logCommits;
    counts.burstIds = [...p.out.querySelectorAll(".as-log-entry")].map((el) => el.dataset.id);
    counts.burstTrimNotice = p.out.querySelector(".as-term-trim-notice")?.textContent;
    p.setLimit(100);
    window.__renderCalls = 0;
    await p.syncTerminalLogs(true);
    counts.defaultBudgetRenderCalls = window.__renderCalls;
    counts.defaultBudgetEntries = p.out.querySelectorAll(".as-log-entry").length;
    counts.logCommits = logCommits;
    return counts;
  });
  // Real pointerdown establishes pointer capture; flood moves within one JS task.
  const resizer = page.locator("[data-sidebar-resizer]");
  const box = await resizer.boundingBox();
  assert.ok(box, "sidebar resizer must be visible");
  await page.mouse.move(box.x + box.width / 2, box.y + 20);
  await page.mouse.down();
  result.resizeWrites = await page.evaluate(async () => {
    let writes = 0;
    const style = window.perf.root.style, original = style.setProperty.bind(style);
    style.setProperty = (...args) => { if (args[0] === "--sidebar-w") writes++; return original(...args); };
    const target = document.querySelector("[data-sidebar-resizer]");
    const x = target.getBoundingClientRect().x;
    for (let i = 1; i <= 100; i++) target.dispatchEvent(new PointerEvent("pointermove", { pointerId: 1, clientX: x + i, bubbles: true }));
    await new Promise(requestAnimationFrame);
    return writes;
  });
  await page.mouse.up();
  result.persistedWidth = await page.evaluate(() => localStorage.getItem("as_sidebar_width"));
  assert.deepEqual(errors, []);
  await page.close();
  return result;
}
try {
  const baselineRef = process.argv[2] || "a55abfb";
  const baseline = await measure(execFileSync("git", ["show", `${baselineRef}:sidecars/ssh-panel/panel.js`], { encoding: "utf8" }));
  const current = await measure(fs.readFileSync("sidecars/ssh-panel/panel.js", "utf8"));
  assert.equal(current.promptWrites, 0);
  assert.equal(current.logCommits, 1);
  assert.equal(current.renderedEntries, 100);
  assert.equal(current.emptyPollScrollReads, 0);
  assert.equal(current.directoryRequests, 1);
  assert.equal(current.resizeWrites, 1);
  assert.equal(current.persistedWidth, baseline.persistedWidth);
  assert.equal(current.burstRenderCalls, 10);
  assert.equal(current.burstCommits, 1);
  assert.deepEqual(current.burstIds, Array.from({ length: 10 }, (_, i) => `burst-${490 + i}`));
  assert.deepEqual(current.burstIds, baseline.burstIds);
  assert.equal(current.burstTrimNotice, baseline.burstTrimNotice);
  assert.equal(current.defaultBudgetRenderCalls, 100);
  assert.equal(current.defaultBudgetEntries, 100);
  assert.equal(current.defaultBudgetEntries, baseline.defaultBudgetEntries);
  console.log(JSON.stringify({ browser: browser.version(), baselineRef, baseline, current,
    note: "Operation counts on a synthetic local fixture, not production FPS. Single-sample timing is diagnostic only." }, null, 2));
} finally {
  await browser.close();
  fs.rmSync(libs, { recursive: true, force: true });
}
