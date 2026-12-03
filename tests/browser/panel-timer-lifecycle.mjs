// Optional complete-panel Chromium controlled-clock check. Setup: tests/browser/README.md.
// node tests/browser/panel-timer-lifecycle.mjs [baseline-git-ref]
import assert from "node:assert/strict";
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { launchBrowser } from "./runtime.mjs";
const runtime = await launchBrowser();
const { browser } = runtime;
async function measure(source) {
  const optimized = source.includes("function startLogPolling()");
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (err) => errors.push(err.message));
  await page.route("http://panel.test/**", (route) => route.fulfill({ contentType: "text/html", body: '<html><head></head><body><nav data-testid="sidebar-navigation-items"><a href="/customizations">Customizations</a></nav></body></html>' }));
  await page.goto("http://panel.test/");
  await page.clock.install();
  await page.evaluate(() => {
    window.syntheticHidden = false;
    Object.defineProperty(document, "hidden", { get: () => window.syntheticHidden, configurable: true });
    window.logRequests = 0; window.intervalCallbacks = {}; window.activeIntervals = new Map();
    const interval = window.setInterval, clear = window.clearInterval;
    window.setInterval = (fn, delay, ...args) => {
      const id = interval(() => { window.intervalCallbacks[delay] = (window.intervalCallbacks[delay] || 0) + 1; fn(...args); }, delay);
      window.activeIntervals.set(id, delay); return id;
    };
    window.clearInterval = (id) => { window.activeIntervals.delete(id); clear(id); };
    localStorage.setItem("as_files_open", "false");
    window.fetch = async (url) => {
      let response = { ok: true };
      if (url.includes("/api/servers")) response.servers = [{ name: "A", hostname: "host", user: "u" }];
      if (url.includes("/api/credentials")) response.credentials = [];
      if (url.includes("/api/history")) response.commands = [];
      if (url.includes("/api/terminal/logs")) { window.logRequests++; response = { ok: true, logs: [], cursor: "test:0", user: "u", host: "host", cwd: "~" }; }
      return { json: async () => response };
    };
    window.setHidden = (hidden) => { window.syntheticHidden = hidden; document.dispatchEvent(new Event("visibilitychange")); };
  });
  await page.addScriptTag({ content: source });
  await page.evaluate(() => window.__agy_ssh_open());
  await page.clock.runFor(500); // Finish initial refresh and the old 400ms startup retry.
  const visible = await page.evaluate(() => [...window.activeIntervals.values()].sort((a, b) => a - b));
  assert.deepEqual(visible, [1200, 2000]);
  await page.evaluate(() => { window.setHidden(true); window.intervalCallbacks = {}; window.logRequests = 0; });
  const hiddenIntervals = await page.evaluate(() => [...window.activeIntervals.values()]);
  await page.clock.runFor(60000);
  const hidden = await page.evaluate(() => ({ intervals: [...window.activeIntervals.values()].sort((a, b) => a - b),
    callbacks: { ...window.intervalCallbacks }, requests: window.logRequests }));
  assert.equal(hidden.requests, 0);
  await page.evaluate(() => window.setHidden(false));
  assert.equal(await page.evaluate(() => window.logRequests), 1, "resume must start an immediate sync");
  await page.evaluate(() => { window.logRequests = 0; window.intervalCallbacks = {}; });
  await page.clock.runFor(6000);
  const resumed = await page.evaluate(() => ({ intervals: [...window.activeIntervals.values()].sort((a, b) => a - b),
    callbacks: { ...window.intervalCallbacks }, requests: window.logRequests }));
  assert.deepEqual(resumed.intervals, [1200, 2000]); assert.equal(resumed.callbacks[1200], 5); assert.equal(resumed.requests, 5);
  // Repeated notifications must neither multiply timers nor reopen a closed panel.
  const transitions = await page.evaluate(() => {
    const counts = [];
    for (let i = 0; i < 20; i++) {
      window.setHidden(true); counts.push(window.activeIntervals.size);
      window.setHidden(false); if (window.activeIntervals.size !== 2) throw new Error("duplicate/missing intervals");
    }
    document.querySelector("[data-panel]").close(); return counts;
  });
  // Native dialog close events are queued on the rendering task source.
  await page.clock.runFor(32);
  await page.waitForFunction(() => ![...window.activeIntervals.values()].includes(1200));
  assert.deepEqual(await page.evaluate(() => [...window.activeIntervals.values()]), [2000]);
  await page.evaluate(() => { window.setHidden(true); window.setHidden(false); });
  assert.equal(await page.locator("[data-panel]").evaluate((el) => el.open), false);
  assert.deepEqual(await page.evaluate(() => [...window.activeIntervals.values()]), [2000]);
  await page.evaluate(() => { window.setHidden(true); window.__agy_ssh_open(); });
  const openedHiddenIntervals = await page.evaluate(() => window.activeIntervals.size);
  await page.evaluate(() => window.setHidden(false));
  assert.deepEqual(await page.evaluate(() => [...window.activeIntervals.values()].sort((a, b) => a - b)), [1200, 2000]);
  await page.evaluate(() => window.__agy_ssh_cleanup());
  assert.equal(await page.evaluate(() => window.activeIntervals.size), 0);
  if (optimized) {
    assert.equal(hiddenIntervals.length, 0); assert.ok(transitions.every((n) => n === 0)); assert.equal(openedHiddenIntervals, 0);
    await page.evaluate(() => { document.querySelector("[data-panel]").close(); window.__agy_ssh_open(); });
    await page.clock.runFor(6000);
    assert.equal(await page.evaluate(() => window.activeIntervals.size), 0, "disposed callbacks cannot re-arm timers");
  }
  assert.deepEqual(errors, []);
  await page.close(); return { hidden, resumed, openedHiddenIntervals, rapidHideCounts: [...new Set(transitions)], cleanupPassed: true };
}
try {
  const baselineRef = process.argv[2] || "c9ef929";
  const baseline = await measure(execFileSync("git", ["show", `${baselineRef}:sidecars/ssh-panel/panel.js`], { encoding: "utf8" }));
  const current = await measure(fs.readFileSync("sidecars/ssh-panel/panel.js", "utf8"));
  assert.deepEqual(current.hidden.intervals, []); assert.deepEqual(current.hidden.callbacks, {});
  console.log(JSON.stringify({ browser: browser.version(), baselineRef, baseline, current,
    note: "Mocked API, synthetic visibility events and controlled 60-second clock. Counts show scheduled panel callbacks, not real hidden-tab throttling, OS CPU wakeups, battery, wall-clock timing or FPS." }, null, 2));
} finally { await runtime.close(); }
