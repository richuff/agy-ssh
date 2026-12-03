// Optional complete-panel Chromium check. Setup: tests/browser/README.md.
// node tests/browser/panel-plain-output.mjs [baseline-git-ref]
import assert from "node:assert/strict";
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { launchBrowser } from "./runtime.mjs";
const runtime = await launchBrowser();
const { browser } = runtime;
const sha = (text) => createHash("sha256").update(text).digest("hex");
async function measure(source) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const errors = [];
  page.on("pageerror", (err) => errors.push(err.message));
  await page.route("http://panel.test/**", (route) => route.fulfill({ contentType: "text/html", body: '<html><head></head><body><nav data-testid="sidebar-navigation-items"><a href="/customizations">Customizations</a></nav></body></html>' }));
  await page.goto("http://panel.test/");
  await page.evaluate(() => { window.fetch = async () => ({ json: async () => ({ ok: true, logs: [], cursor: "test:0" }) }); });
  source = source.replace("function ansiToHtml(text) {", "function ansiToHtml(text) { window.__ansiCalls = (window.__ansiCalls || 0) + 1;");
  source = source.replace('  return "injected";', `
    window.outputTest = { renderLogEntry, out, prepare() { current = {name:"bench",hostname:"host",user:"user"}; filesOpen = false; panel.showModal(); } };
    return "injected";`);
  await page.addScriptTag({ content: source });
  const result = await page.evaluate(() => {
    const f = window.outputTest; f.prepare();
    const html = Object.getOwnPropertyDescriptor(Element.prototype, "innerHTML");
    const text = Object.getOwnPropertyDescriptor(Node.prototype, "textContent");
    let htmlInputChars = 0, textContentChars = 0;
    Object.defineProperty(Element.prototype, "innerHTML", { ...html, set(value) { htmlInputChars += value.length; html.set.call(this, value); } });
    Object.defineProperty(Node.prototype, "textContent", { ...text, set(value) { textContentChars += value.length; text.set.call(this, value); } });
    window.__ansiCalls = 0;
    // Highlight spans are an intentional new feature, not an output change.
    // Unwrap only those spans; compare every other element/attribute/text byte.
    const compatibilityHtml = node => {
      const clone = node.cloneNode(true);
      for (const span of clone.querySelectorAll('span[class^="as-hl-"]')) span.replaceWith(...span.childNodes);
      return clone.outerHTML;
    };
    const stdout = 'hello <&> " 中文🐈\tline\n'.repeat(50000);
    const stderr = '<script>window.__pwn=1</script><img src=x onerror="window.__pwn=1">\n'.repeat(1000);
    const el = f.renderLogEntry({ id: "large", source: "mcp", command: 'echo "<&>"', user: "root", host: "host", cwd: "/work", ms: 12, code: 2, stdout, stderr });
    f.out.appendChild(el);
    const metrics = { htmlInputChars, textContentChars, ansiCalls: window.__ansiCalls,
      outputUtf16Chars: el.querySelector(".as-log-stdout").textContent.length + el.querySelector(".as-log-stderr").textContent.length,
      activeMarkupNodes: el.querySelectorAll("script,img").length, pwned: !!window.__pwn,
      serialized: compatibilityHtml(el), stdout: el.querySelector(".as-log-stdout").textContent, stderr: el.querySelector(".as-log-stderr").textContent };
    f.out.replaceChildren();
    // Differential compatibility corpus: compare complete serialized DOM and text.
    const corpus = [
      { stdout: "" }, { stdout: '<small>&"', stderr: "err" }, { stdout: "a".repeat(4095) },
      { stdout: "a".repeat(4096) }, { stdout: "\r\n" + "line\n\t🐈 &amp; ".repeat(500) + "\r\n" },
      { stdout: "o".repeat(2048), stderr: "e".repeat(2048) }, { stderr: "error ".repeat(1000) },
      { stdout: "\x1b[32m" + "green".repeat(1000) + "\x1b[0m" },
      { stdout: "x".repeat(5000), stderr: "\x1b[31mred\x1b[0m" },
      { stdout: "x".repeat(5000) + "\r\nmiddle\rZ" }, { stdout: "x".repeat(5000) + "\0Z" },
      { stdout: "\x1b[1;32m" + "bold".repeat(2000) }, { stdout: "\x1b[?25h" + "x".repeat(5000) },
      { stdout: " \t".repeat(4096) }, { stdout: '\u000b\u000c &lt; e\u0301 " '.repeat(500) },
    ];
    const snapshots = corpus.map((entry, i) => {
      const n = f.renderLogEntry({ id: String(i), command: '<cmd>"', ...entry });
      return { serialized: compatibilityHtml(n), text: n.textContent };
    });
    return { metrics, snapshots };
  });
  assert.deepEqual(errors, []);
  assert.equal(result.metrics.pwned, false); assert.equal(result.metrics.activeMarkupNodes, 0);
  const { serialized, stdout, stderr, ...counts } = result.metrics;
  const snapshots = result.snapshots.map((s) => ({ dom: sha(s.serialized), text: sha(s.text) }));
  await page.close();
  return { ...counts, serializedSha256: sha(serialized), stdoutSha256: sha(stdout), stderrSha256: sha(stderr), snapshots };
}
try {
  const baselineRef = process.argv[2] || "1052b27";
  const baseline = await measure(execFileSync("git", ["show", `${baselineRef}:sidecars/ssh-panel/panel.js`], { encoding: "utf8" }));
  const current = await measure(fs.readFileSync("sidecars/ssh-panel/panel.js", "utf8"));
  assert.equal(current.ansiCalls, 0); assert.ok(current.htmlInputChars < 1024);
  assert.equal(current.textContentChars, current.outputUtf16Chars);
  assert.equal(current.serializedSha256, baseline.serializedSha256);
  assert.equal(current.stdoutSha256, baseline.stdoutSha256); assert.equal(current.stderrSha256, baseline.stderrSha256);
  assert.deepEqual(current.snapshots, baseline.snapshots);
  const { snapshots: oldSnapshots, ...oldMetrics } = baseline;
  const { snapshots: newSnapshots, ...newMetrics } = current;
  console.log(JSON.stringify({ browser: browser.version(), baselineRef, baseline: oldMetrics, current: newMetrics,
    compatibilityCases: newSnapshots.length,
    note: "Mocked host; UTF-16 input-character/operation counts, not elapsed time, layout, memory or production FPS. DOM hashes match after unwrapping only new syntax spans; text hashes match exactly." }, null, 2));
} finally {
  await runtime.close();
}
