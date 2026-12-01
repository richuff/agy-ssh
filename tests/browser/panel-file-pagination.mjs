// Optional complete-panel Chromium check. Setup: see tests/browser/README.md.
// node tests/browser/panel-file-pagination.mjs [baseline-git-ref]
import assert from "node:assert/strict";
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { launchBrowser } from "./runtime.mjs";
const runtime = await launchBrowser();
const { browser } = runtime;
async function fixture(source) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, acceptDownloads: true });
  const errors = [];
  page.on("pageerror", (err) => errors.push(err.message));
  await page.route("http://panel.test/**", (route) => route.fulfill({ contentType: "text/html", body: '<html><head></head><body><nav data-testid="sidebar-navigation-items"><a href="/customizations">Customizations</a></nav></body></html>' }));
  await page.goto("http://panel.test/");
  await page.evaluate(() => {
    window.calls = [];
    window.mock = { items: [], path: "/work", hold: false };
    window.fetch = async (url, opts) => {
      const body = opts.body ? JSON.parse(opts.body) : {};
      window.calls.push({ url, body });
      let response = { ok: true, logs: [], cursor: "test:0", path: body.path || window.mock.path, items: window.mock.items };
      if (url.endsWith("/api/files/download")) response = { ok: true, contentBase64: "", filename: "empty.txt" };
      if (url.endsWith("/api/files/list") && window.mock.hold) {
        response = await new Promise((resolve) => { window.resolveListing = resolve; });
      }
      return { json: async () => response };
    };
  });
  source = source.replace("function formatBytes(bytes) {", "function formatBytes(bytes) { window.__formats = (window.__formats || 0) + 1;");
  source = source.replace('  return "injected";', `
    window.filesTest = { panel, fileListEl, loadRemoteFiles,
      prepare() { current = { name: "bench", hostname: "host", user: "user" }; servers = [current]; serviceAvailable = true;
        filesOpen = true; fileExplorer.hidden = false; filesResizer.hidden = false; panel.showModal(); },
      show(items, path = "/work") { fileItems = items; currentFileDir = path; filePathInput.value = path; lastFileServer = current.name; renderFileList(); }
    };
    return "injected";`);
  await page.addScriptTag({ content: source });
  const metrics = await page.evaluate(() => {
    const f = window.filesTest; f.prepare();
    const items = Array.from({ length: 5000 }, (_, i) => ({ name: `item-${i}`, type: i % 10 === 1 ? "dir" : "file", size: i }));
    items[200] = { name: ' file <&" ', path: '/work/ file <&" ', type: "file", size: 0 };
    window.mock.items = items;
    window.__formats = 0;
    const start = performance.now(); f.show(items);
    // Force layout in both versions so diagnostic timing includes that cost.
    const scrollHeight = f.fileListEl.scrollHeight;
    return { rows: f.fileListEl.querySelectorAll(".as-file-row").length,
      domElements: f.fileListEl.querySelectorAll("*").length, formattedSizes: window.__formats,
      summary: document.querySelector("[data-file-summary]").textContent,
      initialRenderMs: +(performance.now() - start).toFixed(2), scrollHeight };
  });
  return { page, errors, metrics };
}
try {
  const baselineRef = process.argv[2] || "b2274a7";
  const before = await fixture(execFileSync("git", ["show", `${baselineRef}:sidecars/ssh-panel/panel.js`], { encoding: "utf8" }));
  assert.deepEqual(before.errors, []);
  await before.page.close();
  const after = await fixture(fs.readFileSync("sidecars/ssh-panel/panel.js", "utf8"));
  const { page } = after;
  assert.equal(after.metrics.rows, 201); // 200 entries plus parent
  assert.equal(after.metrics.formattedSizes, 180);
  assert.equal(after.metrics.summary, before.metrics.summary);
  assert.ok(after.metrics.domElements < before.metrics.domElements / 10);
  const prev = page.locator("[data-file-prev]"), next = page.locator("[data-file-next]");
  assert.equal(await prev.isDisabled(), true);
  await next.focus(); await page.keyboard.press("Enter");
  assert.equal(await next.evaluate((el) => document.activeElement === el), true);
  assert.equal(await page.locator("[data-file-page-status]").textContent(), "201–400 / 5000");
  assert.equal(await page.locator("[data-item-name]").first().getAttribute("data-item-name"), ' file <&" ');
  assert.equal(await page.evaluate(() => window.calls.length), 0, "page turns must not fetch");
  assert.equal(await page.locator("[data-file-list]").evaluate((el) => el.scrollTop), 0);
  // Verify delegated actions from page 2 with literal whitespace/HTML-sensitive names.
  const download = page.waitForEvent("download");
  await page.locator("[data-file-download]").first().click();
  assert.equal((await download).suggestedFilename(), "empty.txt");
  assert.equal(await page.evaluate(() => window.calls.at(-1).body.path), '/work/ file <&" ');
  await page.locator("[data-file-delete]").first().click();
  assert.ok((await page.locator("[data-dlg-body]").textContent()).includes('/work/ file <&" '));
  // Cancel deletion; only the explicit confirmation may mutate a remote path.
  await page.locator("[data-dlg-cancel]").click();
  assert.equal(await page.evaluate(() => window.calls.some((c) => c.url.endsWith("/api/files/delete"))), false);
  await page.locator("[data-file-delete]").first().click();
  await page.locator("[data-dlg-ok]").click();
  await page.waitForFunction(() => document.querySelector("[data-dlg]").open === false);
  assert.equal(await page.evaluate(() => window.calls.find((c) => c.url.endsWith("/api/files/delete")).body.path), '/work/ file <&" ');
  assert.equal(await page.locator("[data-file-page-status]").textContent(), "1–200 / 5000");
  await next.click();
  // Directory navigation on page 2 uses the unchanged delegated click handler.
  await page.locator('[data-item-name="item-201"]').click();
  await page.waitForFunction(() => document.querySelector("[data-file-path]").value === "/work/item-201");
  assert.equal(await page.evaluate(() => window.calls.at(-1).body.path), "/work/item-201");
  assert.equal(await page.locator("[data-file-page-status]").textContent(), "1–200 / 5000");
  // Exercise every page, including the final boundary, without additional API calls.
  const requests = await page.evaluate(() => window.calls.length);
  for (let i = 1; i < 25; i++) {
    await next.click();
    assert.equal(await page.locator("[data-item-name]").count(), 200);
  }
  assert.equal(await next.isDisabled(), true);
  assert.equal(await page.locator("[data-file-page-status]").textContent(), "4801–5000 / 5000");
  assert.equal(await page.evaluate(() => window.calls.length), requests);
  // Paging must fit the narrowest supported side pane and the bottom dock.
  for (const dock of ["side", "bottom"]) {
    await page.evaluate((dock) => {
      const f = window.filesTest;
      f.panel.dataset.filesDock = dock;
      document.getElementById("__agy_ssh_root__").style.setProperty("--files-w", "220px");
    }, dock);
    assert.equal(await page.locator("[data-file-pagination]").evaluate((el) => el.scrollWidth <= el.clientWidth), true);
    assert.equal(await page.locator("[data-file-list]").evaluate((el) => el.clientHeight > 0), true);
  }
  // New navigation hides paging while pending and leaves errors undisturbed.
  await page.evaluate(() => { window.mock.hold = true; window.pendingLoad = window.filesTest.loadRemoteFiles("/denied"); });
  assert.equal(await page.locator("[data-file-pagination]").isVisible(), false);
  await page.evaluate(async () => { window.resolveListing({ ok: false, error: "permission denied" }); await window.pendingLoad; window.mock.hold = false; });
  assert.ok((await page.locator("[data-file-list]").textContent()).includes("permission denied"));
  // Small and empty directory behavior, including root without parent navigation.
  await page.evaluate(() => window.filesTest.show([{ name: "only", type: "file" }], "/"));
  assert.equal(await page.locator("[data-file-pagination]").isVisible(), false);
  assert.equal(await page.locator("[data-nav-parent]").count(), 0);
  assert.equal(await page.locator("[data-item-name]").count(), 1);
  await page.evaluate(() => window.filesTest.show([], "/"));
  assert.ok((await page.locator("[data-file-list]").textContent()).includes("当前目录为空"));
  assert.deepEqual(after.errors, []);
  console.log(JSON.stringify({ browser: browser.version(), baselineRef, baseline: before.metrics, current: after.metrics,
    checks: "Keyboard paging/focus, all pages, no paging requests, page-2 download/delete cancellation+confirmation/navigation, narrow/bottom layout, loading/error, small/empty directories passed.",
    note: "Mocked API and synthetic local fixture; diagnostic timing is not a production FPS claim." }, null, 2));
  await page.close();
} finally {
  await runtime.close();
}
