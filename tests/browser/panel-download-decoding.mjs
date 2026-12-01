// Optional complete-panel Chromium check. Setup: tests/browser/README.md.
// node tests/browser/panel-download-decoding.mjs [baseline-git-ref]
import assert from "node:assert/strict";
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { launchBrowser } from "./runtime.mjs";
const runtime = await launchBrowser();
const { browser } = runtime;
const size = 8 * 1024 * 1024 + 2;
const data = Buffer.alloc(size); for (let i = 0; i < size; i++) data[i] = i % 256;
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
async function measure(source, mode) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, acceptDownloads: true });
  const errors = [];
  page.on("pageerror", (err) => errors.push(err.message));
  await page.route("http://panel.test/**", (route) => route.fulfill({ contentType: "text/html", body: '<html><head></head><body><nav data-testid="sidebar-navigation-items"><a href="/customizations">Customizations</a></nav></body></html>' }));
  await page.goto("http://panel.test/");
  await page.evaluate((base64) => {
    window.mockBase64 = base64;
    window.calls = [];
    window.fetch = async (url, opts) => {
      window.calls.push({ url, body: opts.body ? JSON.parse(opts.body) : {} });
      return { json: async () => ({ ok: true, filename: "binary.dat", contentBase64: window.mockBase64 }) };
    };
  }, data.toString("base64"));
  source = source.replace('  return "injected";', `
    window.downloadTest = { downloadRemoteFile,
      prepare() { current = {name:"bench",hostname:"host",user:"user"}; serviceAvailable = true; panel.showModal(); }
    };
    return "injected";`);
  await page.addScriptTag({ content: source });
  await page.evaluate((mode) => {
    window.downloadTest.prepare();
    const metrics = window.decodeMetrics = { nativeCalls: 0, atobCalls: 0, maxEncodedChunk: 0, charCodeCalls: 0, schedulerYields: 0, timerYields: 0 };
    const native = Uint8Array.fromBase64, legacy = window.atob;
    if (mode !== "native") Object.defineProperty(Uint8Array, "fromBase64", { value: undefined, configurable: true });
    else {
      if (typeof native !== "function") throw new Error("Browser must support native fromBase64 for this comparison");
      Uint8Array.fromBase64 = (text) => { metrics.nativeCalls++; metrics.maxEncodedChunk = Math.max(metrics.maxEncodedChunk, text.length); return native.call(Uint8Array, text); };
    }
    window.atob = (text) => { metrics.atobCalls++; metrics.maxEncodedChunk = Math.max(metrics.maxEncodedChunk, text.length); return legacy(text); };
    const charCodeAt = String.prototype.charCodeAt;
    String.prototype.charCodeAt = function (...args) { metrics.charCodeCalls++; return charCodeAt.apply(this, args); };
    if (mode === "timer") Object.defineProperty(globalThis, "scheduler", { value: undefined, configurable: true });
    else {
      const yieldTask = globalThis.scheduler.yield.bind(globalThis.scheduler);
      globalThis.scheduler.yield = () => { metrics.schedulerYields++; return yieldTask(); };
    }
    const timer = window.setTimeout;
    window.setTimeout = (fn, delay, ...args) => { if (delay === 0) metrics.timerYields++; return timer(fn, delay, ...args); };
  }, mode);
  const download = page.waitForEvent("download");
  const metrics = await page.evaluate(async () => {
    await window.downloadTest.downloadRemoteFile("/exact/file \t", "binary.dat");
    return { ...window.decodeMetrics };
  });
  const result = await download;
  assert.equal(result.suggestedFilename(), "binary.dat");
  const actual = fs.readFileSync(await result.path());
  assert.equal(actual.length, size); assert.equal(sha(actual), sha(data));
  assert.equal(await page.evaluate(() => window.calls[0].body.path), "/exact/file \t");
  assert.equal(await page.evaluate(() => window.calls[0].body.server), "bench");
  // Empty and malformed responses must not regress the user-visible behavior.
  await page.evaluate(() => { window.mockBase64 = ""; });
  const empty = page.waitForEvent("download");
  await page.evaluate(() => window.downloadTest.downloadRemoteFile("/empty", "empty"));
  assert.equal(fs.readFileSync(await (await empty).path()).length, 0);
  let unexpectedDownloads = 0;
  page.on("download", () => unexpectedDownloads++);
  await page.evaluate(async () => { window.mockBase64 = "AA=!"; await window.downloadTest.downloadRemoteFile("/bad", "bad"); });
  assert.equal(unexpectedDownloads, 0);
  assert.ok((await page.locator("[data-upload-toast]").textContent()).includes("下载失败"));
  assert.deepEqual(errors, []);
  await page.close();
  return { ...metrics, downloadedBytes: actual.length, sha256: sha(actual) };
}
try {
  const baselineRef = process.argv[2] || "d21a4aa";
  const baseline = await measure(execFileSync("git", ["show", `${baselineRef}:sidecars/ssh-panel/panel.js`], { encoding: "utf8" }), "native");
  const source = fs.readFileSync("sidecars/ssh-panel/panel.js", "utf8");
  const native = await measure(source, "native"), fallback = await measure(source, "legacy"), timer = await measure(source, "timer");
  const chunkCount = Math.ceil(data.toString("base64").length / (1024 * 1024));
  assert.equal(native.atobCalls, 0); assert.equal(native.charCodeCalls, 0); assert.equal(native.nativeCalls, chunkCount);
  for (const metrics of [native, fallback, timer]) {
    assert.ok(metrics.maxEncodedChunk <= 1024 * 1024);
    assert.equal(metrics.schedulerYields + metrics.timerYields, chunkCount - 1);
    assert.equal(metrics.sha256, baseline.sha256);
  }
  assert.equal(fallback.nativeCalls, 0); assert.equal(fallback.atobCalls, chunkCount); assert.equal(fallback.charCodeCalls, size);
  assert.equal(timer.schedulerYields, 0); assert.equal(timer.timerYields, chunkCount - 1);
  console.log(JSON.stringify({ browser: browser.version(), baselineRef, baseline, native, fallback, timer,
    note: "Mocked API; hashes verify real browser downloads. Instrumented operation counts, bounded chunks and task yields are not production FPS, duration or total-memory measurements." }, null, 2));
} finally {
  await runtime.close();
}
