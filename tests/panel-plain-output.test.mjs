import { readSource } from "./helpers/source.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
const source = readSource(new URL("../sidecars/ssh-panel/panel.js", import.meta.url));
const start = source.indexOf("  function ansiToHtml("), end = source.indexOf("  function renderWelcomeBanner(", start);
assert.ok(start >= 0 && end > start);
function harness() {
  const counts = { htmlChars: 0, escapedChars: 0, textChars: 0, ansiCalls: 0 };
  function node() {
    let html = "", text = "";
    return { dataset: {}, className: "", children: [], appendChild(child) { this.children.push(child); },
      get innerHTML() { return html; }, set innerHTML(value) { html = value; counts.htmlChars += value.length; },
      get textContent() { return text; }, set textContent(value) { text = value; counts.textChars += value.length; } };
  }
  const ctx = vm.createContext({ document: { createElement: node }, currentServerUser: "user", currentServerHost: "host",
    esc(value) { const text = String(value ?? ""); counts.escapedChars += text.length;
      return text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])); } });
  ctx.counts = counts;
  vm.runInContext(source.slice(start, end) + "const originalAnsi=ansiToHtml;ansiToHtml=(text)=>{counts.ansiCalls++;return originalAnsi(text);};this.render=renderLogEntry;", ctx);
  return { ctx, counts, render: (entry) => ctx.render({ id: "one", command: "echo", ...entry }) };
}
test("a long plain output bypasses ANSI conversion and large HTML parser input", () => {
  const h = harness(), text = 'hello <&> " world\n'.repeat(10000), el = h.render({ stdout: text });
  assert.equal(el.children.length, 1); assert.equal(el.children[0].className, "as-log-stdout");
  assert.equal(el.children[0].textContent, text.replace(/\n$/, ""));
  assert.equal(h.counts.ansiCalls, 0); assert.ok(h.counts.htmlChars < 1000); assert.ok(h.counts.escapedChars < 100);
});
test("the 4096-character threshold applies to cleaned output rather than command length", () => {
  for (const size of [0, 1, 4095, 4096, 4097]) {
    const h = harness(), el = h.render({ stdout: "a".repeat(size), command: "x".repeat(5000) });
    assert.equal(el.children.length, size >= 4096 ? 1 : 0);
    assert.equal(h.counts.ansiCalls, size > 0 && size < 4096 ? 1 : 0);
  }
});
test("stdout and stderr share the threshold but stay separate and ordered", () => {
  const h = harness(), el = h.render({ stdout: "o".repeat(2048), stderr: "e".repeat(2048) });
  assert.deepEqual(el.children.map((n) => n.className), ["as-log-stdout", "as-log-stderr"]);
  assert.equal(el.children[0].textContent, "o".repeat(2048)); assert.equal(el.children[1].textContent, "e".repeat(2048));
});
test("long stderr-only output keeps stderr styling without adding an empty stdout block", () => {
  const h = harness(), el = h.render({ stderr: "error ".repeat(1000) });
  assert.equal(el.children.length, 1); assert.equal(el.children[0].className, "as-log-stderr"); assert.equal(h.counts.ansiCalls, 0);
});
test("plain output keeps literal markup inert instead of passing it to innerHTML", () => {
  const h = harness(), text = '<img src=x onerror="alert(1)"><script>run()</script>&amp;'.repeat(100), el = h.render({ stdout: text });
  assert.equal(el.children[0].textContent, text); assert.doesNotMatch(el.innerHTML, /<img|<script/);
  assert.equal(el.children[0].innerHTML, "");
});
test("plain output preserves Unicode, tabs, internal linefeeds and literal entities", () => {
  const h = harness(), text = "中文 🐈\talpha\n\nbeta &lt; &amp; e\u0301 ".repeat(200), el = h.render({ stdout: text });
  assert.equal(el.children[0].textContent, text);
});
test("edge CR/LF trimming remains unchanged before choosing the fast path", () => {
  const h = harness(), text = "x\ny".repeat(2000), el = h.render({ stdout: "\r\n\n" + text + "\n\r\n" });
  assert.equal(el.children[0].textContent, text);
});
test("ANSI-colored large output stays on the existing HTML conversion path", () => {
  const h = harness(), el = h.render({ stdout: "\x1b[32m" + "green".repeat(1000) + "\x1b[0m" });
  assert.equal(el.children.length, 0); assert.equal(h.counts.ansiCalls, 1); assert.match(el.innerHTML, /color:#34d399/);
});
test("ANSI in stderr keeps both streams on the original combined HTML path", () => {
  const h = harness(), el = h.render({ stdout: "plain".repeat(1000), stderr: "\x1b[31mred\x1b[0m" });
  assert.equal(el.children.length, 0); assert.equal(h.counts.ansiCalls, 2); assert.match(el.innerHTML, /color:#f87171/);
});
test("internal CR/CRLF and NUL retain HTML-parser normalization by using the old path", () => {
  for (const control of ["\r", "\r\n", "\0"]) {
    const h = harness(), el = h.render({ stdout: "a".repeat(5000) + control + "b" });
    assert.equal(el.children.length, 0); assert.equal(h.counts.ansiCalls, 1);
  }
});
test("other ESC sequences and unclosed SGR keep the existing conversion behavior", () => {
  for (const sequence of ["\x1b[2J", "\x1b[?25h", "\x1b[32m", "\x1bZ"]) {
    const h = harness(), el = h.render({ stdout: sequence + "a".repeat(5000) });
    assert.equal(el.children.length, 0); assert.equal(h.counts.ansiCalls, 1);
  }
});
test("metadata remains escaped and retains MCP, timing, nonzero exit and root prompt markers", () => {
  const h = harness(), el = h.render({ id: "id", source: "mcp", user: "root", host: "<host>", cwd: "/<dir>",
    command: '<script>"', code: 2, ms: 12, stdout: "a".repeat(5000) });
  assert.equal(el.dataset.id, "id"); assert.equal(el.dataset.source, "mcp");
  assert.match(el.innerHTML, /&lt;host&gt;/); assert.match(el.innerHTML, /&lt;script&gt;&quot;/);
  assert.match(el.innerHTML, /as-p-char">#/); assert.match(el.innerHTML, /as-badge-mcp/);
  assert.match(el.innerHTML, /12ms/); assert.match(el.innerHTML, /\[exit 2\]/);
});
test("small output still uses the original path including HTML escaping", () => {
  const h = harness(), el = h.render({ stdout: '<small>&"', stderr: "err" });
  assert.equal(el.children.length, 0); assert.equal(h.counts.ansiCalls, 2); assert.match(el.innerHTML, /&lt;small&gt;&amp;&quot;/);
});
test("large whitespace-only output is not truncated or treated as empty", () => {
  const h = harness(), text = " \t".repeat(4096), el = h.render({ stdout: text });
  assert.equal(el.children[0].textContent, text);
});
