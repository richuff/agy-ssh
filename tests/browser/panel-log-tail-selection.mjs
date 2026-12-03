// Optional complete-panel Chromium/backend-selector comparison. Setup: tests/browser/README.md.
// node tests/browser/panel-log-tail-selection.mjs [baseline-git-ref]
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { launchBrowser } from "./runtime.mjs";
const runtime = await launchBrowser();
const { browser } = runtime;
const hash = (value) => createHash("sha256").update(value).digest("hex");
function section(source, from, to) { const a = source.indexOf(from), b = source.indexOf(to, a); assert.ok(a >= 0 && b > a); return source.slice(a, b); }
async function measure(panelSource, serverSource) {
  let reads = 0, requests = 0, responseBytes = 0, identityMetadataBytes = 0, epochId = 0;
  const selectorReads = [];
  const responseBodies = [];
  const ctx = vm.createContext({ URL, randomUUID: () => `test-epoch-${++epochId}`, process: { env: { AGY_SSH_MAX_LOGS: "500" } },
    ensureServers: () => [{ name: "A", user: "alice", hostname: "host" }], connectionCredential: () => ({ credential: null }),
    sessionManager: { serverDefaults: new Map(), sessions: new Map() },
    json: (_res, value, status = 200) => {
      // Snapshot selector reads before serialization accesses returned sequence fields.
      selectorReads.push(reads); reads = 0;
      const body = JSON.stringify(value); reads = 0;
      // The session-tabs feature intentionally adds empty identity fields to
      // this sessionless fixture. Preserve exact equality for every other byte.
      const compatible = JSON.stringify(JSON.parse(body), (key, item) =>
        (key === "session" || key === "alias") && item === "" ? undefined : item);
      identityMetadataBytes += Buffer.byteLength(body) - Buffer.byteLength(compatible);
      requests++; responseBytes += Buffer.byteLength(body); responseBodies.push(compatible); return { body, status };
    } });
  vm.runInContext(section(serverSource, "const serverTerminalLogs =", "/* ---------------- HTTP") +
    'this.push=pushTerminalLog;this.lists=serverTerminalLogs;this.route=(url,method="GET")=>{const u=new URL(url,"http://local"),p=u.pathname,res=null;try {' +
    section(serverSource, '    if (p === "/api/terminal/logs" && method === "GET")', "    /* ---- 测试") +
    '}catch(e){return json(res,{ok:false,error:e.message},e.statusCode||500);}};', ctx);
  function push(id, server = "A") {
    const entry = ctx.push(server, { id, command: `printf '${id} <&>'`, stdout: `\u001b[32m${id}\u001b[0m\n`, timestamp: 1000 });
    const sequence = entry.sequence;
    Object.defineProperty(entry, "sequence", { enumerable: true, get() { reads++; return sequence; } });
  }
  for (let i = 0; i < 500; i++) push(`seed-${i}`);
  const page = await browser.newPage(), errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("http://panel.test/**", (route) => route.fulfill({ contentType: "text/html", body: '<html><head></head><body><nav data-testid="sidebar-navigation-items"><a href="/customizations">Customizations</a></nav></body></html>' }));
  await page.goto("http://panel.test/");
  await page.exposeFunction("backendApi", (url, method) => ctx.route(url, method));
  await page.evaluate(() => {
    window.fetch = async (url, options) => {
      const result = await window.backendApi(url, options?.method || "GET");
      return { json: async () => JSON.parse(result.body) };
    };
  });
  panelSource = panelSource.replace('  return "injected";', `
    window.tailTest={sync:syncTerminalLogs,clear:clearTerminalLogs,out,
      prepare(){current={name:"A",hostname:"host",user:"alice"};serviceAvailable=true;filesOpen=false;maxTerminalLogs=100;panel.showModal();},
      select(name){current={name,hostname:"host",user:"alice"};},html(){const clone=out.cloneNode(true);
        // Only unwrap the new syntax spans, preserving all text and other DOM.
        for(const span of clone.querySelectorAll('span[class^="as-hl-"]'))span.replaceWith(...span.childNodes);
        return clone.innerHTML;},ids(){return [...out.querySelectorAll(".as-log-entry")].map(el=>el.dataset.id);}};
    return "injected";`);
  await page.addScriptTag({ content: panelSource });
  await page.evaluate(async () => { window.tailTest.prepare(); await window.tailTest.sync(); });
  async function snapshot() { return page.evaluate(() => ({ ids: window.tailTest.ids(), html: window.tailTest.html() })); }
  const initial = await snapshot(); assert.equal(initial.ids.length, 100); assert.equal(initial.ids[0], "seed-400");
  reads = requests = responseBytes = identityMetadataBytes = 0; selectorReads.length = responseBodies.length = 0;
  await page.evaluate(async () => { for (let i = 0; i < 100; i++) await window.tailTest.sync(); });
  const idle = { requests, sequenceReads: selectorReads.reduce((a, b) => a + b, 0), responseBytes, identityMetadataBytes, responsesHash: hash(responseBodies.join("\n")) };
  assert.deepEqual(await snapshot(), initial);
  reads = requests = responseBytes = identityMetadataBytes = 0; selectorReads.length = responseBodies.length = 0;
  for (let i = 0; i < 100; i++) { push(`new-${i}`); await page.evaluate(() => window.tailTest.sync()); }
  const incremental = { requests, sequenceReads: selectorReads.reduce((a, b) => a + b, 0), responseBytes, identityMetadataBytes, responsesHash: hash(responseBodies.join("\n")) };
  const final = await snapshot(); assert.deepEqual(final.ids, Array.from({ length: 100 }, (_, i) => `new-${i}`));
  const snapshots = [hash(initial.html), hash(final.html)];
  // Global sequence advances on another server without causing duplicate A rows.
  push("other", "B"); await page.evaluate(() => window.tailTest.sync()); assert.deepEqual(await snapshot(), final);
  await page.evaluate(async () => { window.tailTest.select("B"); await window.tailTest.sync(); });
  assert.deepEqual((await snapshot()).ids, ["other"]);
  await page.evaluate(async () => { window.tailTest.select("A"); await window.tailTest.sync(); });
  assert.deepEqual((await snapshot()).ids, final.ids); snapshots.push(hash((await snapshot()).html));
  // A clear by another client rotates the epoch; the open panel must discard old rows.
  ctx.route("/api/terminal/logs?server=A", "DELETE"); push("after-clear");
  await page.evaluate(() => window.tailTest.sync()); assert.deepEqual((await snapshot()).ids, ["after-clear"]);
  snapshots.push(hash((await snapshot()).html));
  // A panel clear returns a new cursor; the next append must not be lost.
  await page.evaluate(() => window.tailTest.clear()); push("after-panel-clear");
  await page.evaluate(() => window.tailTest.sync()); assert.deepEqual((await snapshot()).ids, ["after-panel-clear"]);
  snapshots.push(hash((await snapshot()).html));
  await page.evaluate(() => window.__agy_ssh_cleanup()); assert.deepEqual(errors, []);
  await page.close(); return { idle, incremental, snapshots };
}
try {
  const baselineRef = process.argv[2] || "8e398f9";
  const oldPanel = execFileSync("git", ["show", `${baselineRef}:sidecars/ssh-panel/panel.js`], { encoding: "utf8" });
  const oldServer = execFileSync("git", ["show", `${baselineRef}:sidecars/ssh-panel/server.mjs`], { encoding: "utf8" });
  const baseline = await measure(oldPanel, oldServer);
  const current = await measure(fs.readFileSync("sidecars/ssh-panel/panel.js", "utf8"), fs.readFileSync("sidecars/ssh-panel/server.mjs", "utf8"));
  assert.equal(baseline.idle.sequenceReads, 50000); assert.equal(current.idle.sequenceReads, 100);
  assert.equal(baseline.incremental.sequenceReads, 50000); assert.equal(current.incremental.sequenceReads, 200);
  for (const mode of ["idle", "incremental"]) {
    assert.equal(current[mode].requests, 100); assert.equal(current[mode].responseBytes - current[mode].identityMetadataBytes, baseline[mode].responseBytes - baseline[mode].identityMetadataBytes);
    assert.equal(current[mode].responsesHash, baseline[mode].responsesHash);
  }
  assert.deepEqual(current.snapshots, baseline.snapshots);
  console.log(JSON.stringify({ browser: browser.version(), baselineRef, baseline, current,
    checks: "Panel DOM hashes match after unwrapping only new syntax spans; API responses match excluding only empty session/alias fields; idle polls, single-entry updates, other-server sequence gaps, switching servers, external epoch reset and panel clear passed.",
    note: "Mocked fetch transport with actual backend log storage/selector/route, synthetic 500-retained-entry fixture. Counts exclude JSON serialization and are not request/payload reductions, timings, CPU, memory or FPS measurements. Full/reset pages still return all retained entries." }, null, 2));
} finally { await runtime.close(); }
