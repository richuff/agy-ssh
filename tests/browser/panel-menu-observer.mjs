// Optional complete-panel Chromium check. Setup: tests/browser/README.md.
// node tests/browser/panel-menu-observer.mjs [baseline-git-ref]
import assert from "node:assert/strict";
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { launchBrowser } from "./runtime.mjs";
const runtime = await launchBrowser();
const { browser } = runtime;
async function measure(source) {
  const optimized = source.includes("function observeMenuMount()");
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (err) => errors.push(err.message));
  await page.route("http://panel.test/**", (route) => route.fulfill({ contentType: "text/html", body: '<html><head></head><body><div id="app"><aside id="sidebar"><nav data-testid="sidebar-navigation-items"><a href="/customizations">Customizations</a></nav></aside><main><section id="editor"></section><section id="new-parent"></section></main></div></body></html>' }));
  await page.goto("http://panel.test/");
  await page.evaluate(() => {
    window.fetch = async () => ({ json: async () => ({ ok: true, servers: [], credentials: [], history: [], logs: [], cursor: "test:0" }) });
    const Original = window.MutationObserver;
    window.MutationObserver = class extends Original {
      constructor(callback) {
        const probe = { callbacks: 0, records: 0, targets: [] };
        super((records, observer) => { probe.callbacks++; probe.records += records.length; callback(records, observer); });
        this.probe = probe;
      }
      observe(target, options) { this.probe.targets.push({ target, options }); super.observe(target, options); }
      disconnect() { this.probe.targets = []; super.disconnect(); }
    };
  });
  // Select the production menu observer, excluding browser/test-runner observers.
  source = source.replace('  return "injected";', '  window.probe = mo.probe; return "injected";');
  await page.addScriptTag({ content: source });
  const menu = page.locator("#__agy_ssh_item__");
  await menu.waitFor();
  const counts = await page.evaluate(async () => {
    window.probe.callbacks = 0; window.probe.records = 0;
    const editor = document.getElementById("editor"), logs = document.querySelector("[data-out]");
    for (let i = 0; i < 5000; i++) {
      const target = i % 2 ? editor : logs, child = document.createElement("span");
      target.appendChild(child); child.remove();
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
    return { unrelatedMutationCallbacks: window.probe.callbacks, unrelatedMutationRecords: window.probe.records,
      steadyObservedTargets: window.probe.targets.length, steadySubtreeTargets: window.probe.targets.filter((t) => t.options.subtree).length };
  });
  // Repair a removed menu, including its live click handler.
  await menu.evaluate((el) => el.remove()); await menu.waitFor();
  assert.equal(await menu.count(), 1);
  await menu.click(); await page.waitForFunction(() => document.querySelector("[data-panel]").open);
  await page.locator("[data-close]").click();
  // Replace the full sidebar, not just the nav's children.
  await page.evaluate(() => {
    document.getElementById("sidebar").outerHTML = '<aside id="sidebar"><nav data-testid="sidebar-navigation-items"><a href="/customizations">Customizations</a></nav></aside>';
  });
  await menu.waitFor(); assert.equal(await menu.count(), 1);
  // Move the same nav into an entirely different ancestor chain.
  await page.evaluate(() => document.getElementById("new-parent").appendChild(document.querySelector('[data-testid="sidebar-navigation-items"]')));
  if (optimized) await page.waitForFunction(() => window.probe.targets.some((t) => t.target.id === "new-parent"));
  await menu.evaluate((el) => el.remove()); await menu.waitFor();
  assert.equal(await menu.locator("..").getAttribute("data-testid"), "sidebar-navigation-items");
  // Remove the nav entirely: discovery must broaden and later narrow again.
  await page.evaluate(() => document.querySelector('[data-testid="sidebar-navigation-items"]').remove());
  await page.waitForFunction(() => window.probe.targets.some((t) => t.target === document.body && t.options.subtree));
  await page.evaluate(() => {
    const nested = document.createElement("section");
    nested.innerHTML = '<nav data-testid="sidebar-navigation-items"><a href="/customizations">Customizations</a></nav>';
    document.getElementById("new-parent").appendChild(nested);
  });
  await menu.waitFor();
  if (optimized) await page.waitForFunction(() => window.probe.targets.length > 1 && window.probe.targets.every((t) => !t.options.subtree));
  assert.equal(await menu.count(), 1);
  const recoveryScope = await page.evaluate(() => ({ targets: window.probe.targets.length, subtreeTargets: window.probe.targets.filter((t) => t.options.subtree).length }));
  // Cleanup must discard queued repair callbacks and all scoped registrations.
  await page.evaluate(async () => {
    document.getElementById("__agy_ssh_item__").remove(); await Promise.resolve();
    window.__agy_ssh_cleanup(); await new Promise((resolve) => setTimeout(resolve, 180));
  });
  assert.equal(await menu.count(), 0); assert.equal(await page.evaluate(() => window.probe.targets.length), 0);
  assert.deepEqual(errors, []);
  await page.close();
  return { ...counts, recoveryScope, repairsPassed: true, cleanupPassed: true };
}
try {
  const baselineRef = process.argv[2] || "1519116";
  const baseline = await measure(execFileSync("git", ["show", `${baselineRef}:sidecars/ssh-panel/panel.js`], { encoding: "utf8" }));
  const current = await measure(fs.readFileSync("sidecars/ssh-panel/panel.js", "utf8"));
  assert.equal(current.unrelatedMutationCallbacks, 0); assert.equal(current.unrelatedMutationRecords, 0);
  assert.equal(current.steadySubtreeTargets, 0); assert.equal(current.recoveryScope.subtreeTargets, 0);
  console.log(JSON.stringify({ browser: browser.version(), baselineRef, baseline, current,
    note: "Synthetic host/DOM workload with mocked API. Counts are records delivered to the menu observer, not all browser mutations, memory, durations or FPS." }, null, 2));
} finally {
  await runtime.close();
}
