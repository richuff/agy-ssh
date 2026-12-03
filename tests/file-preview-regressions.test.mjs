import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { TextDecoder } from "node:util";
import { readSource, sourceSection as section } from "./helpers/source.mjs";
const source = readSource(new URL("../sidecars/ssh-panel/panel.js", import.meta.url));
function fixture() {
  const pending = [], dialogs = [], toasts = [], decoded = [];
  const ctx = vm.createContext({ current: { name: "A" }, serviceAvailable: true, panelDisposed: false, panel: { open: true },
    fileItems: [], TextDecoder, Blob, URL: { createObjectURL: () => "blob:test" },
    esc: value => String(value ?? "").replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])),
    formatBytes: String, fileCredentialPayload: server => ({ server }), showToast: (...args) => toasts.push(args),
    api: (url, options) => new Promise(resolve => pending.push({ url, options, resolve })),
    decodeDownloadBase64: async text => { decoded.push(text); return new Uint8Array(Buffer.from(text, "base64")); },
    openDialog: (title, html) => dialogs.push({ title, html }), dlgBody: { querySelector: () => null },
    downloadRemoteFile() {} });
  // State precedes the helpers in the fixed implementation; old source has none.
  const start = source.includes("  let previewRequestGeneration") ? "  let previewRequestGeneration" : "  function detectPreviewImageMime";
  vm.runInContext(section(source, start, "  function promptNewFolder("), ctx);
  return { ctx, pending, dialogs, toasts, decoded };
}
const response = text => ({ ok: true, contentBase64: Buffer.from(text).toString("base64") });
test("preview sends a transfer bound even without directory metadata", async () => {
  const h = fixture(), task = h.ctx.previewRemoteFile("/f.txt", "f.txt");
  assert.equal(h.pending[0].options.body.maxBytes, 512 * 1024);
  h.pending[0].resolve(response("hello")); await task; assert.equal(h.dialogs.length, 1);
});
test("preview response after switching servers cannot open a dialog", async () => {
  const h = fixture(), task = h.ctx.previewRemoteFile("/f.txt", "f.txt"); h.ctx.current = { name: "B" };
  h.pending[0].resolve(response("secret from A")); await task; assert.equal(h.dialogs.length, 0);
});
test("newest preview wins when responses arrive in reverse order", async () => {
  const h = fixture(), first = h.ctx.previewRemoteFile("/one", "one"), second = h.ctx.previewRemoteFile("/two", "two");
  h.pending[1].resolve(response("new")); await second; h.pending[0].resolve(response("old")); await first;
  assert.deepEqual(h.dialogs.map(x => x.title), ["two"]);
});
test("closed panel cannot be reopened by a delayed preview", async () => {
  const h = fixture(), task = h.ctx.previewRemoteFile("/f", "f"); h.ctx.panel.open = false;
  h.pending[0].resolve(response("old")); await task; assert.equal(h.dialogs.length, 0);
});
test("oversize preview response is rejected before decoding despite stale metadata", async () => {
  const h = fixture(), task = h.ctx.previewRemoteFile("/f", "f");
  h.pending[0].resolve(response("x".repeat(512 * 1024 + 1))); await task;
  assert.equal(h.dialogs.length, 0); assert.equal(h.decoded.length, 0);
  assert.match(h.toasts.at(-1)[0], /上限/);
});
test("directory oversize guard avoids network I/O", async () => {
  const h = fixture(); h.ctx.fileItems = [{ name: "f", size: 512 * 1024 + 1 }];
  await h.ctx.previewRemoteFile("/f", "f"); assert.equal(h.pending.length, 0); assert.match(h.dialogs[0].html, /上限/);
});
test("newline-heavy preview has bounded line DOM without altering source", () => {
  const h = fixture(), text = "x\n".repeat(20000);
  const html = h.ctx.renderCodeViewerHtml(text);
  assert.ok((html.match(/class="as-code-line"/g) || []).length <= 3000);
  assert.match(html, /仅显示前/); assert.equal(text.length, 40000);
});
test("code highlighting escapes remote markup and keeps Unicode", () => {
  const h = fixture(), html = h.ctx.renderCodeViewerHtml('const x = "<img onerror=alert(1)>"; // 中文');
  assert.ok(!html.includes("<img")); assert.ok(html.includes("&lt;img")); assert.ok(html.includes("中文"));
});
test("preview from another tab on the same server is discarded", async () => {
  const h = fixture(); h.ctx.activeSessionId = "a1";
  const task = h.ctx.previewRemoteFile("/f", "f"); h.ctx.activeSessionId = "a2";
  h.pending[0].resolve(response("wrong tab")); await task; assert.equal(h.dialogs.length, 0);
});
