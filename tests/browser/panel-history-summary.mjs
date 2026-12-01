// Optional complete-panel Chromium check. Setup: tests/browser/README.md.
// node tests/browser/panel-history-summary.mjs [baseline-git-ref]
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { execFileSync } from "node:child_process";
import { launchBrowser } from "./runtime.mjs";
const runtime = await launchBrowser();
const { browser } = runtime;
function section(source, from, to) { const a = source.indexOf(from), b = source.indexOf(to, a); assert.ok(a >= 0 && b > a); return source.slice(a, b); }
async function measure(panelSource, serverSource) {
  let records = Array.from({ length: 100 }, (_, i) => ({ command: `printf 'command-${i}'`, out: "x".repeat(500), server: "A", session: "session", at: 100 - i, ok: true, ms: i }));
  let requests = 0, bytes = 0, failRequests = false;
  const ctx = vm.createContext({ URL, readHistory: () => records, json: (_res, value) => JSON.stringify(value) });
  const helper = serverSource.includes("function recentHistoryCommands(") ? section(serverSource, "function recentHistoryCommands(", "function pushHistory(") : "";
  vm.runInContext(helper + 'this.route=(url)=>{const u=new URL(url,"http://localhost"),p=u.pathname,res=null;' +
    section(serverSource, '    if (p === "/api/history")', "    /* ---- 持久化会话管理") + '};', ctx);
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (err) => errors.push(err.message));
  await page.route("http://panel.test/**", (route) => route.fulfill({ contentType: "text/html", body: '<html><head></head><body><nav data-testid="sidebar-navigation-items"><a href="/customizations">Customizations</a></nav></body></html>' }));
  await page.route("http://127.0.0.1:18761/**", async (route) => {
    const headers = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "Content-Type", "Access-Control-Allow-Methods": "GET, OPTIONS", "Cache-Control": "no-store" };
    if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers });
    requests++;
    const body = failRequests ? JSON.stringify({ ok: false, error: "history unavailable" }) : ctx.route(route.request().url());
    bytes += Buffer.byteLength(body);
    await route.fulfill({ status: failRequests ? 503 : 200, headers, contentType: "application/json", body });
  });
  await page.goto("http://panel.test/");
  panelSource = panelSource.replace('  return "injected";', `
    window.historyTest = { loadHistory, history, input, list: $("[data-hist]"),
      prepare() { current = {name:"bench",hostname:"host",user:"user"}; serviceAvailable = true; filesOpen = false; panel.showModal(); renderControls(); }
    };
    return "injected";`);
  await page.addScriptTag({ content: panelSource });
  await page.evaluate(async () => {
    const f = window.historyTest; f.prepare(); await f.loadHistory();
    if (f.list.children.length !== 20) throw new Error("Expected 20 recent history buttons");
    f.history.open = true; f.list.firstElementChild.focus();
    window.historyWrites = 0;
    const html = Object.getOwnPropertyDescriptor(Element.prototype, "innerHTML");
    Object.defineProperty(f.list, "innerHTML", { get() { return html.get.call(this); }, set(value) { window.historyWrites++; html.set.call(this, value); } });
    window.historyFocusedRow = f.list.firstElementChild;
  });
  requests = 0; bytes = 0;
  const metrics = await page.evaluate(async () => {
    for (let i = 0; i < 100; i++) await window.historyTest.loadHistory();
    const f = window.historyTest;
    return { htmlWrites: window.historyWrites, focusPreserved: document.activeElement === window.historyFocusedRow,
      commands: [...f.list.querySelectorAll("[data-cmd]")].map((b) => b.dataset.cmd) };
  });
  metrics.requests = requests; metrics.responseJsonBytes = bytes; metrics.bytesPerResponse = bytes / requests;
  assert.equal(requests, 100);
  // Fresh results must not be hidden by the identical-markup cache.
  const newest = "printf 'fresh <&>'";
  records = [{ command: newest, out: "fresh", server: "A" }, ...records].slice(0, 100);
  await page.evaluate(() => window.historyTest.loadHistory());
  assert.equal(await page.locator("[data-hist] button").first().getAttribute("data-cmd"), newest);
  await page.evaluate(() => { window.historyTest.history.open = true; });
  await page.locator("[data-hist] button").first().click();
  assert.equal(await page.locator("[data-input]").inputValue(), newest);
  assert.equal(await page.locator("[data-run]").isDisabled(), false);
  assert.equal(await page.locator("[data-history]").evaluate((el) => el.open), false);
  failRequests = true;
  await page.evaluate(() => window.historyTest.loadHistory());
  assert.equal(await page.locator("[data-hist] button").first().getAttribute("data-cmd"), newest);
  failRequests = false; records = [];
  await page.evaluate(async () => { window.historyTest.history.open = true; await window.historyTest.loadHistory(); });
  assert.equal(await page.locator("[data-history]").isVisible(), false);
  assert.equal(await page.locator("[data-history]").evaluate((el) => el.open), false);
  assert.deepEqual(errors, []);
  await page.close(); return metrics;
}
try {
  const baselineRef = process.argv[2] || "5b6845a";
  const oldPanel = execFileSync("git", ["show", `${baselineRef}:sidecars/ssh-panel/panel.js`], { encoding: "utf8" });
  const oldServer = execFileSync("git", ["show", `${baselineRef}:sidecars/ssh-panel/server.mjs`], { encoding: "utf8" });
  const newPanel = fs.readFileSync("sidecars/ssh-panel/panel.js", "utf8"), newServer = fs.readFileSync("sidecars/ssh-panel/server.mjs", "utf8");
  const baseline = await measure(oldPanel, oldServer), current = await measure(newPanel, newServer), legacyBackend = await measure(newPanel, oldServer);
  assert.equal(current.htmlWrites, 0); assert.equal(current.focusPreserved, true);
  assert.equal(legacyBackend.htmlWrites, 0); assert.equal(legacyBackend.focusPreserved, true);
  assert.deepEqual(current.commands, baseline.commands); assert.deepEqual(legacyBackend.commands, baseline.commands);
  assert.ok(current.responseJsonBytes < baseline.responseJsonBytes / 20);
  assert.equal(legacyBackend.responseJsonBytes, baseline.responseJsonBytes);
  console.log(JSON.stringify({ browser: browser.version(), baselineRef, baseline, current, legacyBackend,
    checks: "Fresh changes, literal command selection/run availability, failure preservation, empty-menu close/hide and older-backend compatibility passed.",
    note: "Mocked API transport using real backend route/selection code. JSON body sizes and DOM writes are not total network traffic, elapsed time, memory or production FPS." }, null, 2));
} finally { await runtime.close(); }
