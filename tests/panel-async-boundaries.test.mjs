import { readSource } from "./helpers/source.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
const source = readSource(new URL("../sidecars/ssh-panel/panel.js", import.meta.url));
function section(from, to) { const a = source.indexOf(from), b = source.indexOf(to, a); assert.ok(a >= 0 && b > a); return source.slice(a, b); }
function operations() {
  const pending = [], loads = [], logs = [], toasts = []; let submit;
  const ctx = vm.createContext({ current: { name: "A" }, serviceAvailable: true, filesOpen: true, currentFileDir: "/A", currentServerCwd: "/A",
    filePathInput: { value: "/A" }, setFilesOpen() {}, readFileAsBase64: async () => "eA==", fileCredentialPayload: (server) => ({ server }),
    api: (url, options) => new Promise((resolve) => pending.push({ url, options, resolve })),
    request: (url, options) => new Promise((resolve) => pending.push({ url, options, resolve })),
    loadRemoteFiles: async (path) => { loads.push({ server: ctx.current?.name, path }); },
    showToast: (...args) => toasts.push(args), log: (...args) => logs.push(args), formatBytes: String, joinRemotePath: (a, b) => `${a}/${b}`, esc: String,
    openDialog: (_title, _fields, callback) => { submit = callback; }, showConfirm: (_title, _message, callback) => { submit = callback; } });
  vm.runInContext(section("  async function uploadFiles(", "  async function downloadRemoteFile(") +
    section("  function promptNewFolder(", "  /* File Explorer Events */"), ctx);
  return { ctx, pending, loads, logs, toasts, submit: () => submit,
    switch() { ctx.current = { name: "B" }; ctx.currentFileDir = "/B"; ctx.filePathInput.value = "/B"; } };
}
for (const kind of ["upload", "mkdir", "delete"]) {
  for (const switched of [true, false]) {
    test(`${kind} completion ${switched ? "does not list a different server after selection changes" : "refreshes its original server"}`, async () => {
      const h = operations(); let task;
      if (kind === "upload") { task = h.ctx.uploadFiles([{ name: "file", size: 1 }]); await new Promise(setImmediate); }
      if (kind === "mkdir") { h.ctx.promptNewFolder(); task = h.submit()({ get: () => "folder" }); }
      if (kind === "delete") { h.ctx.confirmDeleteRemoteItem("/A/file", "file"); task = h.submit()(); }
      assert.equal(h.pending.length, 1); assert.equal(h.pending[0].options.body.server, "A");
      if (switched) h.switch();
      h.pending[0].resolve({ ok: true }); await task;
      assert.deepEqual(h.loads, switched ? [] : [{ server: "A", path: "/A" }]);
    });
  }
}
test("delete refresh uses the current directory on the same server", async () => {
  const h = operations(); h.ctx.confirmDeleteRemoteItem("/A/file", "file"); const task = h.submit()();
  h.ctx.currentFileDir = "/A/sub"; h.pending[0].resolve({ ok: true }); await task;
  assert.deepEqual(h.loads, [{ server: "A", path: "/A/sub" }]);
});
test("multi-file upload remains bound to its original server without refreshing the newly selected server", async () => {
  const h = operations(); const task = h.ctx.uploadFiles([{ name: "one", size: 1 }, { name: "two", size: 1 }]); await new Promise(setImmediate);
  h.switch(); h.pending[0].resolve({ ok: true });
  for (let i = 0; i < 10 && h.pending.length < 2; i++) await new Promise(setImmediate);
  assert.equal(h.pending.length, 2); assert.equal(h.pending[1].options.body.server, "A");
  h.pending[1].resolve({ ok: true }); await task; assert.deepEqual(h.loads, []);
});
for (const kind of ["upload", "mkdir", "delete"]) {
  test(`${kind} preserves original session and skips refresh after switching tabs`, async () => {
    const h = operations(); h.ctx.activeSessionId = "a1";
    h.ctx.fileCredentialPayload = server => ({ server, session: h.ctx.activeSessionId });
    let task;
    if (kind === "upload") { task = h.ctx.uploadFiles([{ name: "file", size: 1 }]); await new Promise(setImmediate); }
    else if (kind === "mkdir") { h.ctx.promptNewFolder(); h.ctx.activeSessionId = "a2"; task = h.submit()({ get: () => "folder" }); }
    else { h.ctx.confirmDeleteRemoteItem("/A/file", "file"); h.ctx.activeSessionId = "a2"; task = h.submit()(); }
    assert.equal(h.pending[0].options.body.session, "a1");
    h.ctx.activeSessionId = "a2"; h.pending[0].resolve({ ok: true }); await task;
    assert.deepEqual(h.loads, []);
  });
}
function poller() {
  const pending = [], children = []; let prompts = 0;
  const ctx = vm.createContext({ current: { name: "A" }, panel: { open: true }, document: { hidden: false }, lastSyncServer: null, lastSyncCursor: null,
    renderedLogIds: new Set(), maxTerminalLogs: 100,
    out: { replaceChildren() { children.length = 0; }, append(...nodes) { children.push(...nodes); }, appendChild(node) { children.push(node); },
      get childElementCount() { return children.length; }, querySelector: () => null, scrollHeight: 0, scrollTop: 0, clientHeight: 0 },
    updateInputPrompt() { prompts++; }, renderLogEntry: (entry) => entry, renderWelcomeBanner: () => ({ id: "welcome" }), trimTerminalLogs() {},
    api: () => new Promise((resolve) => pending.push(resolve)) });
  vm.runInContext(section("  let logRequestGeneration", "  async function clearTerminalLogs("), ctx);
  return { ctx, children, pending, prompts: () => prompts };
}
test("a log response arriving after close does not render, update prompt or consume cursor", async () => {
  const h = poller(), task = h.ctx.syncTerminalLogs(); h.ctx.panel.open = false;
  h.pending[0]({ ok: true, logs: [{ id: "late" }], cursor: "stream:1" }); await task;
  assert.deepEqual(h.children, []); assert.equal(h.prompts(), 0); assert.equal(h.ctx.lastSyncCursor, null);
  h.ctx.panel.open = true; const retry = h.ctx.syncTerminalLogs(); h.pending[1]({ ok: true, logs: [{ id: "late" }], cursor: "stream:1" }); await retry;
  assert.equal(h.children[0].id, "late"); assert.equal(h.ctx.lastSyncCursor, "stream:1");
});
test("a reset response arriving after close cannot clear retained rows", async () => {
  const h = poller(); const first = h.ctx.syncTerminalLogs(); h.pending[0]({ ok: true, logs: [{ id: "kept" }], cursor: "stream:1" }); await first;
  const next = h.ctx.syncTerminalLogs(); h.ctx.panel.open = false; h.pending[1]({ ok: true, reset: true, logs: [], cursor: "new:0" }); await next;
  assert.equal(h.children[0].id, "kept"); assert.equal(h.ctx.lastSyncCursor, "stream:1");
});
