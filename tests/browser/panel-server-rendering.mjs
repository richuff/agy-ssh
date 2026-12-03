// Optional complete-panel Chromium check. Setup: tests/browser/README.md.
// node tests/browser/panel-server-rendering.mjs [baseline-git-ref]
import assert from "node:assert/strict";
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { launchBrowser } from "./runtime.mjs";
const runtime = await launchBrowser();
const { browser } = runtime;
async function measure(source) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const errors = [];
  page.on("pageerror", (err) => errors.push(err.message));
  await page.route("http://panel.test/**", (route) => route.fulfill({ contentType: "text/html", body: '<html><head></head><body><nav data-testid="sidebar-navigation-items"><a href="/customizations">Customizations</a></nav></body></html>' }));
  await page.goto("http://panel.test/");
  await page.evaluate(() => {
    window.calls = [];
    const sessions = [];
    window.fetch = async (url, opts) => {
      const body = opts.body ? JSON.parse(opts.body) : {};
      window.calls.push({ url, body });
      if (url.endsWith("/api/sessions/start")) {
        const session = { id: `test-${sessions.length}`, server: body.server, cwd: "~" };
        sessions.push(session);
        return { json: async () => ({ ok: true, session }) };
      }
      if (url.endsWith("/api/sessions/list")) return { json: async () => ({ ok: true, sessions }) };
      return { json: async () => ({ ok: true, logs: [], cursor: "test:0", history: [] }) };
    };
  });
  source = source.replace('  return "injected";', `
    window.uiTest = { input, runBtn, search, srvList, root, renderControls, renderServers, renderServerStates,
      start() { servers = Array.from({length:200}, (_, i) => ({name: "node-" + i, hostname: "host-" + i, user: "u", group: i % 2 ? "work" : "默认"}));
        current = servers[0]; serviceAvailable = true; filesOpen = false; panel.showModal(); renderServers(); renderServerStates(); renderControls(); },
      setActivity(value) { activity = value; renderControls(); },
      setOnline(value) { serviceAvailable = value; renderControls(); },
      setResult(name, state) { connectionResults.set(name, {state}); renderServerStates(); },
      changeAddress() { servers.find(s => s.name === "node-19").hostname = "changed-host"; renderServers(); renderServerStates(); }
    };
    return "injected";`);
  await page.addScriptTag({ content: source });
  const counts = await page.evaluate(async () => {
    const f = window.uiTest; f.start();
    const result = { commandDisabledAssignments: 0 };
    const observer = new MutationObserver(() => {});
    observer.observe(f.root, { attributes: true, childList: true, subtree: true });
    const originals = [HTMLInputElement, HTMLButtonElement].map((type) => ({ type, descriptor: Object.getOwnPropertyDescriptor(type.prototype, "disabled") }));
    for (const { type, descriptor } of originals) Object.defineProperty(type.prototype, "disabled", {
      ...descriptor, set(value) { if (f.root.contains(this)) result.commandDisabledAssignments++; descriptor.set.call(this, value); },
    });
    for (let i = 0; i < 100; i++) { f.input.value = `echo ${i}`; f.input.dispatchEvent(new Event("input", { bubbles: true })); }
    result.commandDomMutations = observer.takeRecords().length;
    for (const { type, descriptor } of originals) Object.defineProperty(type.prototype, "disabled", descriptor);
    result.runEnabledAfterTyping = !f.runBtn.disabled;
    for (let i = 0; i < 100; i++) f.renderServerStates();
    result.unchangedStateMutations = observer.takeRecords().length;
    let listWrites = 0;
    const html = Object.getOwnPropertyDescriptor(Element.prototype, "innerHTML");
    Object.defineProperty(f.srvList, "innerHTML", { get() { return html.get.call(this); }, set(value) { listWrites++; html.set.call(this, value); } });
    for (let i = 0; i < 100; i++) { f.search.value = i === 99 ? "node-19" : "node-1"; f.search.dispatchEvent(new Event("input", { bubbles: true })); }
    await new Promise(requestAnimationFrame);
    result.searchListWrites = listWrites;
    result.filteredNames = [...f.srvList.querySelectorAll("[data-name]")].map((el) => el.dataset.name);
    const focusedRow = f.srvList.querySelector("[data-name]"); focusedRow.focus(); listWrites = 0;
    for (let i = 0; i < 100; i++) { f.renderServers(); f.renderServerStates(); }
    result.identicalListWrites = listWrites;
    result.focusPreserved = document.activeElement === focusedRow;
    observer.disconnect();
    return result;
  });
  // Behavior checks use real DOM input/click events and the actual panel handlers.
  const input = page.locator("[data-input]"), run = page.locator("[data-run]");
  await input.fill("   "); assert.equal(await run.isDisabled(), true);
  await input.fill("pwd"); assert.equal(await run.isDisabled(), false);
  await page.evaluate(() => window.uiTest.setActivity("执行中…"));
  assert.equal(await input.isDisabled(), true); assert.equal(await run.isDisabled(), true);
  assert.equal(await page.locator("[data-status]").textContent(), "执行中…");
  await page.evaluate(() => { window.uiTest.setActivity(""); window.uiTest.setOnline(false); });
  assert.equal(await input.isDisabled(), true); assert.equal(await run.isDisabled(), true);
  await page.evaluate(() => window.uiTest.setOnline(true));
  assert.equal(await run.isDisabled(), false);
  await page.evaluate(() => window.uiTest.setResult("node-19", "failed"));
  assert.equal(await page.locator('[data-name="node-19"] .as-server-state').getAttribute("aria-label"), "连接失败");
  await page.evaluate(() => window.uiTest.changeAddress());
  assert.ok((await page.locator('[data-name="node-19"]').textContent()).includes("changed-host"));
  await page.locator('[data-name="node-19"]').click();
  await page.waitForFunction(() => document.querySelector('[data-name="node-19"] .as-server-state').dataset.state === "ok");
  assert.equal(await page.locator('[data-name="node-19"]').getAttribute("aria-pressed"), "true");
  assert.equal(await page.evaluate(() => window.calls.find((c) => c.url.endsWith("/api/test")).body.server), "node-19");
  await input.fill("pwd"); await run.click();
  await page.waitForFunction(() => window.calls.some((c) => c.url.endsWith("/api/exec")) && document.querySelector("[data-input]").disabled === false);
  assert.equal(await page.evaluate(() => window.calls.find((c) => c.url.endsWith("/api/exec")).body.command), "pwd");
  assert.equal(await page.evaluate(() => window.calls.find((c) => c.url.endsWith("/api/exec")).body.server), "node-19");
  assert.deepEqual(errors, []);
  await page.close();
  return counts;
}
try {
  const baselineRef = process.argv[2] || "4d4ff4c";
  const baseline = await measure(execFileSync("git", ["show", `${baselineRef}:sidecars/ssh-panel/panel.js`], { encoding: "utf8" }));
  const current = await measure(fs.readFileSync("sidecars/ssh-panel/panel.js", "utf8"));
  assert.equal(current.commandDisabledAssignments, 1);
  assert.equal(current.commandDomMutations, 1);
  assert.equal(current.unchangedStateMutations, 0);
  assert.equal(current.searchListWrites, 1);
  assert.equal(current.identicalListWrites, 0);
  assert.equal(current.focusPreserved, true);
  assert.equal(current.runEnabledAfterTyping, true);
  assert.deepEqual(current.filteredNames, baseline.filteredNames);
  console.log(JSON.stringify({ browser: browser.version(), baselineRef, baseline, current,
    checks: "Command typing/clear, busy/offline transitions, changed server addresses/states, row selection and command execution passed in both versions.",
    note: "Mocked API and synthetic event bursts; operation counts are not production FPS measurements." }, null, 2));
} finally {
  await runtime.close();
}
