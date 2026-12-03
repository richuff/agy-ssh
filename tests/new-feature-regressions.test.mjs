import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { randomUUID } from "node:crypto";
import { readSource, sourceSection as section } from "./helpers/source.mjs";
const panel = readSource(new URL("../sidecars/ssh-panel/panel.js", import.meta.url));
const server = readSource(new URL("../sidecars/ssh-panel/server.mjs", import.meta.url));
const plain = x => JSON.parse(JSON.stringify(x));
function logsBackend() {
  const sessions = new Map([["a", { id: "a", alias: "alias-a", server: "A", cwd: "/a" }], ["b", { id: "b", server: "B", cwd: "/b" }]]);
  const ctx = vm.createContext({ randomUUID, URL, process: { env: {} }, ensureServers: () => [], connectionCredential: () => ({}),
    sessionManager: { get: id => sessions.get(id) || [...sessions.values()].find(s => s.alias === id), sessions, serverDefaults: new Map() },
    json: (_, body, status = 200) => ({ body, status }) });
  vm.runInContext(section(server, "const serverTerminalLogs =", "/* ---------------- HTTP") +
    'this.push=pushTerminalLog; this.route=async function(url,method="GET"){const u=new URL(url,"http://test"),p=u.pathname,res={};' +
    section(server, '    if (p === "/api/terminal/logs" && method === "GET")', "    /* ---- 测试") + '};', ctx);
  return ctx;
}
for (const method of ["GET", "DELETE"]) test(`session logs ${method} rejects another server's session`, async () => {
  const b = logsBackend(); b.push("A", { id: "kept", session: "a" });
  const r = await b.route("/api/terminal/logs?server=A&session=b", method);
  assert.equal(r.status, 409);
  assert.equal((await b.route("/api/terminal/logs?server=A")).body.logs.length, 1);
});
test("session-only clear cannot silently clear every server", async () => {
  const b = logsBackend(); b.push("A", { session: "a" });
  assert.equal((await b.route("/api/terminal/logs?session=a", "DELETE")).status, 400);
  assert.equal((await b.route("/api/terminal/logs?server=A")).body.logs.length, 1);
});
test("session alias and closed-session history remain filterable; clear preserves siblings", async () => {
  const b = logsBackend(); b.push("A", { id: "a-log", session: "a" }); b.push("A", { id: "old-log", session: "closed" });
  assert.deepEqual(plain((await b.route("/api/terminal/logs?server=A&session=alias-a")).body.logs.map(x => x.id)), ["a-log"]);
  await b.route("/api/terminal/logs?server=A&session=a", "DELETE");
  assert.deepEqual(plain((await b.route("/api/terminal/logs?server=A&session=closed")).body.logs.map(x => x.id)), ["old-log"]);
});
for (const batch of [false, true]) test(`persistent ${batch ? "batch" : "exec"} logs retain session identity`, async () => {
  const emitted = [], s = { id: "a", alias: "alias-a", cwd: "/a", run: async () => ({ ok: true, stdout: "ok", code: 0 }) };
  const ctx = vm.createContext({ readBody: async () => ({ server: "A", command: "pwd", commands: ["pwd", "ls"] }),
    ensureServers: () => [{ name: "A" }], connectionCredential: () => ({}), checkCommand: () => null, clampTimeout: () => 100,
    sessionManager: { getOrCreateSession: async () => s }, audit() {}, pushHistory() {}, pushTerminalLog: (_, e) => emitted.push(e),
    json: (_, body) => body, console });
  vm.runInContext('this.route=async function(){const p=' + JSON.stringify(batch ? "/api/exec/batch" : "/api/exec") + ',method="POST",req={},res={};' +
    section(server, '    if (p === "/api/exec" && method === "POST")', "    /* ---- 终端日志查询") + '};', ctx);
  assert.equal((await ctx.route()).ok, true);
  assert.equal(emitted.length, batch ? 2 : 1);
  for (const e of emitted) { assert.equal(e.session, "a"); assert.equal(e.alias, "alias-a"); }
});
function poller() {
  const pending = [], children = [];
  const ctx = vm.createContext({ current: { name: "A" }, activeSessionId: "a1", lastSyncSession: "", panel: { open: true }, document: { hidden: false },
    lastSyncServer: null, lastSyncCursor: null, renderedLogIds: new Set(), maxTerminalLogs: 100,
    out: { replaceChildren() { children.length = 0; }, append(...nodes) { children.push(...nodes); }, appendChild(x) { children.push(x); },
      get childElementCount() { return children.length; }, querySelector: () => null, scrollHeight: 0, scrollTop: 0, clientHeight: 0 },
    updateInputPrompt() {}, renderLogEntry: x => x, renderWelcomeBanner: () => ({}), trimTerminalLogs() {},
    api: url => new Promise(resolve => pending.push({ url, resolve })) });
  vm.runInContext(section(panel, "  let logRequestGeneration", "  function trimTerminalLogs"), ctx);
  return { ctx, pending, children };
}
test("switching sessions does not wait for the old session poll or consume its response", async () => {
  const h = poller(), old = h.ctx.syncTerminalLogs(); h.ctx.activeSessionId = "a2";
  const next = h.ctx.syncTerminalLogs(); assert.equal(h.pending.length, 2);
  h.pending[1].resolve({ ok: true, logs: [{ id: "new" }], cursor: "stream:2" }); await next;
  h.pending[0].resolve({ ok: true, logs: [{ id: "old" }], cursor: "stream:1" }); await old;
  assert.equal(h.children[0].id, "new"); assert.equal(h.ctx.lastSyncCursor, "stream:2");
});
test("session changed before a new poll discards the stale response", async () => {
  const h = poller(), task = h.ctx.syncTerminalLogs(); h.ctx.activeSessionId = "a2";
  h.pending[0].resolve({ ok: true, logs: [{ id: "old" }], cursor: "stream:1" }); await task;
  assert.equal(h.children.length, 0); assert.equal(h.ctx.lastSyncCursor, null);
});
test("session clear response cannot publish a cursor into another session", async () => {
  const h = poller(), task = h.ctx.clearTerminalLogs(); h.ctx.activeSessionId = "a2";
  h.pending[0].resolve({ ok: true, cursor: "stream:1" }); await task;
  assert.equal(h.ctx.lastSyncCursor, null);
});
function sessionUi(api) {
  const ctx = vm.createContext({ current: { name: "A" }, servers: [{ name: "A" }, { name: "B" }], activeSessions: [], activeSessionId: "", serviceAvailable: true,
    panelDisposed: false, sessionTabsEl: null, sessionAddBtn: null, api, connectionBody: name => ({ server: name }), syncTerminalLogs: async () => {}, showToast() {},
    input: { disabled: false, value: "" }, runBtn: {}, document: { activeElement: null }, activity: "", renderControls() {}, loadHistory: async () => {},
    log() {}, out: { replaceChildren() {} }, clearTerminalLogs() {} });
  vm.runInContext(section(panel, "  let sessionsLoadGen", "  if (sessionAddBtn)") +
    section(panel, "  async function runCommand(", "  async function testConnection("), ctx);
  return ctx;
}
test("failed session creation never dispatches the command through exec fallback", async () => {
  const calls = [], ctx = sessionUi(async (url) => { calls.push(url); return { ok: false, error: "host key rejected" }; });
  await ctx.runCommand("touch important");
  assert.deepEqual(calls.filter(x => x === "/api/exec" || x === "/api/sessions/send"), []);
});
test("late session creation cannot select a session on a different current server", async () => {
  let resolve;
  const ctx = sessionUi(url => url === "/api/sessions/start" ? new Promise(r => { resolve = r; }) : Promise.resolve({ ok: true, sessions: [{ id: "a", server: "A" }, { id: "b", server: "B" }] }));
  const task = ctx.startNewSession("A"); ctx.current = { name: "B" }; ctx.activeSessionId = "b";
  resolve({ ok: true, session: { id: "a", server: "A" } }); await task;
  assert.equal(ctx.activeSessionId, "b");
});
test("session refresh repairs an active session belonging to another server", async () => {
  const ctx = sessionUi(async () => ({ ok: true, sessions: [{ id: "a", server: "A" }, { id: "b", server: "B" }] }));
  ctx.activeSessionId = "b"; await ctx.loadSessionsList(); assert.equal(ctx.activeSessionId, "a");
});
for (const limit of [512 * 1024, 0, -1, "512", 10 * 1024 * 1024 + 1]) test(`file read limit ${JSON.stringify(limit)} is enforced before transfer`, async () => {
  let cap = null, ended = 0;
  const ctx = vm.createContext({ readBody: async () => ({ server: "A", path: "/f", maxBytes: limit }),
    getSftpContext: async () => ({ sftp: { end() { ended++; } }, session: {} }), resolveRemotePath: async () => "/f",
    path: { posix: { basename: () => "f" } }, readSftpFileBounded: async (_, __, max) => { cap = max; return Buffer.from("x"); },
    audit() {}, json: (_, body, status = 200) => ({ body, status }) });
  vm.runInContext('this.route=async function(){const p="/api/files/read",method="POST",req={},res={},u=new URL("http://test");' +
    section(server, '    if ((p === "/api/files/read"', "    /* ---- SFTP 文件上传") + '};', vm.createContext(Object.assign(ctx, { URL })));
  const r = await ctx.route();
  if (limit === 512 * 1024) { assert.equal(r.status, 200); assert.equal(cap, limit); assert.equal(ended, 1); }
  else { assert.equal(r.status, 400); assert.equal(cap, null); assert.equal(ended, 0); }
});
test("UI command pins its session and passes login draft through identity-checked exec", async () => {
  const calls = [], ctx = sessionUi(async (url, options) => { calls.push({ url, options }); return { ok: true, sessions: [{ id: "a", server: "A" }] }; });
  ctx.activeSessionId = "a"; ctx.activeSessions = [{ id: "a", server: "A" }];
  ctx.connectionBody = server => ({ server, username: "new-user", credentialId: "" });
  await ctx.runCommand("pwd"); const call = calls.find(c => c.url === "/api/exec");
  assert.ok(call, "command must use identity-checked exec");
  assert.equal(call.options.body.session, "a"); assert.equal(call.options.body.username, "new-user");
  assert.ok(!calls.some(c => c.url === "/api/sessions/send"));
});
test("rejected close preserves selection and reports the server error", async () => {
  const errors = [], ctx = sessionUi(async () => ({ ok: false, error: "close rejected" }));
  ctx.activeSessionId = "a"; ctx.showToast = message => errors.push(message);
  await ctx.closeSessionById("a"); assert.equal(ctx.activeSessionId, "a"); assert.match(errors[0], /close rejected/);
});
test("SFTP payload follows the selected session only on its owning server", () => {
  const ctx = vm.createContext({ activeSessionId: "a", activeSessions: [{ id: "a", server: "A" }],
    connectionBody: server => ({ server }), sessionCredentials: new Map() });
  vm.runInContext(section(panel, "  function fileCredentialPayload(", "  let fileRequestGeneration"), ctx);
  assert.equal(ctx.fileCredentialPayload("A").session, "a"); assert.equal(ctx.fileCredentialPayload("B").session, undefined);
});
test("same-directory loads in different sessions are not coalesced or applied out of order", async () => {
  const pending = [], rendered = [], ctx = vm.createContext({ current: { name: "A" }, activeSessionId: "a1", serviceAvailable: true,
    currentFileDir: "~", currentServerCwd: "~", filePathInput: {}, dropTargetDir: {}, fileListEl: {}, fileSummaryEl: {}, filePagination: {},
    filesLoading: false, lastFileServer: null, fileItems: [], renderControls() {}, esc: String,
    fileCredentialPayload: () => ({ server: "A", session: ctx.activeSessionId }),
    api: (_, options) => new Promise(resolve => pending.push({ options, resolve })), renderFileList() { rendered.push(ctx.fileItems[0].name); } });
  vm.runInContext(section(panel, "  let fileRequestGeneration", "  function renderFileList("), ctx);
  const first = ctx.loadRemoteFiles("~"); ctx.activeSessionId = "a2"; const second = ctx.loadRemoteFiles("~");
  assert.equal(pending.length, 2); assert.equal(pending[0].options.body.session, "a1"); assert.equal(pending[1].options.body.session, "a2");
  pending[1].resolve({ ok: true, path: "/two", items: [{ name: "two" }] }); await second;
  pending[0].resolve({ ok: true, path: "/one", items: [{ name: "one" }] }); await first;
  assert.deepEqual(rendered, ["two"]);
});
test("concurrent starts on the same server are deduplicated and next start can run", async () => {
  const starts = [], ctx = sessionUi(url => url === "/api/sessions/start"
    ? new Promise(resolve => starts.push(resolve)) : Promise.resolve({ ok: true, sessions: [{ id: "a", server: "A" }] }));
  const first = ctx.startNewSession("A"), second = ctx.startNewSession("A"); assert.equal(starts.length, 1);
  starts[0]({ ok: true, session: { id: "a", server: "A" } });
  assert.equal((await first).id, "a"); assert.equal((await second).id, "a");
  const third = ctx.startNewSession("A"); assert.equal(starts.length, 2);
  starts[1]({ ok: false, error: "rejected" }); assert.equal(await third, null);
  const fourth = ctx.startNewSession("A"); assert.equal(starts.length, 3);
  starts[2]({ ok: false, error: "rejected" }); await fourth;
});
