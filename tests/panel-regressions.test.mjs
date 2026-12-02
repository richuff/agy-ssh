import { readSource } from "./helpers/source.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
const panel = readSource(new URL("../sidecars/ssh-panel/panel.js", import.meta.url));
function section(src, from, to) {
  const a = src.indexOf(from), b = src.indexOf(to, a);
  assert.ok(a >= 0 && b > a);
  return src.slice(a, b);
}
function logs() {
  const pending = [], prompts = [], children = [];
  const out = { replaceChildren() { children.length = 0; }, appendChild(x) { children.push(x); }, append(...nodes) { children.push(...nodes); },
    get childElementCount() { return children.length; }, querySelector() { return null; }, scrollHeight: 0, scrollTop: 0, clientHeight: 0 };
  const ctx = vm.createContext({ current: { name: "A" }, document: { hidden: false }, panel: { open: true }, lastSyncServer: null,
    lastSyncCursor: null, renderedLogIds: new Set(), maxTerminalLogs: 100, out,
    api: (url) => new Promise((resolve, reject) => pending.push({ url, resolve, reject })),
    updateInputPrompt: (_user, host) => prompts.push(host), renderLogEntry: (x) => x,
    renderWelcomeBanner: () => ({}), trimTerminalLogs() {} });
  vm.runInContext(section(panel, "  let logRequestGeneration", "  function trimTerminalLogs") + "this.sync = syncTerminalLogs;", ctx);
  return { ctx, pending, prompts, children };
}
const reply = (host) => ({ ok: true, host, cursor: "stream:20", logs: [{ id: host, timestamp: host === "A" ? 30 : 20 }] });
test("late response from another server cannot overwrite terminal or log cursor", async () => {
  const h = logs(); const a = h.ctx.sync(); h.ctx.current = { name: "B" }; const b = h.ctx.sync();
  h.pending[1].resolve(reply("B")); await b; h.pending[0].resolve(reply("A")); await a;
  assert.deepEqual(h.prompts, ["B"]); assert.deepEqual(h.children.map((x) => x.id), ["B"]);
  assert.equal(h.ctx.lastSyncCursor, "stream:20");
});
test("log polling is single-flight and recovers after errors; forced refresh supersedes earlier response", async () => {
  const h = logs(); const a = h.ctx.sync(); await h.ctx.sync(); assert.equal(h.pending.length, 1);
  h.pending[0].reject(new Error("offline")); await a;
  const b = h.ctx.sync(), c = h.ctx.sync(true);
  h.pending[2].resolve(reply("new")); await c; h.pending[1].resolve(reply("old")); await b;
  assert.deepEqual(h.prompts, ["new"]);
});
test("empty online download produces a zero-byte Blob", async () => {
  const blobs = [], toasts = [];
  const ctx = vm.createContext({ current: { name: "A" }, serviceAvailable: true,
    api: async () => ({ ok: true, contentBase64: "", filename: "empty" }), fileCredentialPayload: () => ({}),
    showToast: (...args) => toasts.push(args), atob: (s) => Buffer.from(s, "base64").toString("binary"), Uint8Array,
    Blob: class { constructor(parts) { blobs.push(parts[0]); } },
    URL: { createObjectURL: () => "blob:test", revokeObjectURL() {} }, setTimeout: (fn) => fn(),
    document: { body: { appendChild() {} }, createElement: () => ({ click() {}, remove() {} }) } });
  vm.runInContext(section(panel, "  async function downloadRemoteFile(", "  function promptNewFolder(") + "this.download = downloadRemoteFile;", ctx);
  await ctx.download("/empty", "empty"); assert.equal(blobs[0].byteLength, 0); assert.equal(toasts.at(-1)[1], "ok");
});
test("file browser ignores out-of-order directory results and retains latest loading state", async () => {
  const pending = [], rendered = [];
  const ctx = vm.createContext({ current: { name: "A" }, serviceAvailable: true, currentFileDir: "~", currentServerCwd: "~",
    filePathInput: {}, dropTargetDir: {}, fileListEl: {}, fileSummaryEl: {}, filePagination: {}, filesLoading: false, lastFileServer: null,
    fileItems: [], renderControls() {}, esc: String, fileCredentialPayload: () => ({}),
    api: () => new Promise((resolve) => pending.push(resolve)), renderFileList() { rendered.push(ctx.currentFileDir); } });
  vm.runInContext(section(panel, "  let fileRequestGeneration", "  function renderFileList(") + "this.load = loadRemoteFiles;", ctx);
  const a = ctx.load("/old"), b = ctx.load("/new");
  pending[0]({ ok: true, path: "/old", items: [] }); await a; assert.equal(ctx.filesLoading, true);
  pending[1]({ ok: true, path: "/new", items: [] }); await b;
  assert.deepEqual(rendered, ["/new"]); assert.equal(ctx.filesLoading, false);
});
