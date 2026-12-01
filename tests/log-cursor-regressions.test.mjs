import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import http from "node:http";
import { randomUUID } from "node:crypto";
const source = fs.readFileSync(new URL("../sidecars/ssh-panel/server.mjs", import.meta.url), "utf8");
const panel = fs.readFileSync(new URL("../sidecars/ssh-panel/panel.js", import.meta.url), "utf8");
function section(src, from, to) {
  const a = src.indexOf(from), b = src.indexOf(to, a);
  assert.ok(a >= 0 && b > a);
  return src.slice(a, b);
}
const plain = (value) => JSON.parse(JSON.stringify(value));
function backend() {
  const clock = { now: 1000 };
  const ctx = vm.createContext({ randomUUID, process: { env: { AGY_SSH_MAX_LOGS: "20" } },
    Date: class extends Date { static now() { return clock.now; } }, URL,
    ensureServers: () => [], connectionCredential: () => ({ credential: null }),
    sessionManager: { serverDefaults: new Map(), sessions: new Map() },
    json: (_res, body, status = 200) => ({ status, body }),
  });
  vm.runInContext(section(source, "const serverTerminalLogs =", "/* ---------------- HTTP") +
    'this.push=pushTerminalLog;this.page=getTerminalLogPage;this.route=async function(url,method="GET") {' +
    'const u=new URL(url,"http://localhost"),p=u.pathname,res={};try {' +
    section(source, '    if (p === "/api/terminal/logs" && method === "GET")', "    /* ---- 测试") +
    '}catch(e){return json(res,{ok:false,error:e.message},e.statusCode||500);}};', ctx);
  return { ctx, clock, push: (id, server = "A") => ctx.push(server, { id, command: id }) };
}
function frontend(api) {
  const children = [];
  const out = { replaceChildren() { children.length = 0; }, appendChild(x) { children.push(x); }, append(...nodes) { children.push(...nodes); },
    get childElementCount() { return children.length; },
    querySelector(selector) { return selector === ".as-term-welcome" ? children.find((entry) => entry.id === "welcome") : null; }, scrollHeight: 0, scrollTop: 0, clientHeight: 0 };
  const ctx = vm.createContext({ current: { name: "A" }, document: { hidden: false }, panel: { open: true }, lastSyncServer: null,
    lastSyncCursor: null, renderedLogIds: new Set(), maxTerminalLogs: 100, out, api,
    updateInputPrompt() {}, renderLogEntry: (entry) => entry, renderWelcomeBanner: () => ({ id: "welcome", remove() { children.splice(children.indexOf(this), 1); } }), trimTerminalLogs() {} });
  vm.runInContext(section(panel, "  let logRequestGeneration", "  function trimTerminalLogs") +
    "this.sync=syncTerminalLogs;this.clear=clearTerminalLogs;", ctx);
  return { ctx, ids: () => children.map((entry) => entry.id) };
}
test("same-millisecond logs are delivered once across incremental pages", () => {
  const b = backend(); b.push("first"); const first = b.ctx.page("A"); b.push("second");
  const next = b.ctx.page("A", first.cursor);
  assert.deepEqual(plain(next.logs.map((e) => e.id)), ["second"]);
  assert.equal(next.logs[0].timestamp, first.logs[0].timestamp);
  assert.equal(next.logs[0].sequence, first.logs[0].sequence + 1);
  assert.equal(b.ctx.page("A", next.cursor).logs.length, 0);
});
test("wall-clock rollback cannot hide a newly appended log", () => {
  const b = backend(); b.push("before"); const before = b.ctx.page("A"); b.clock.now = 100; b.push("after");
  assert.deepEqual(plain(b.ctx.page("A", before.cursor).logs.map((e) => e.id)), ["after"]);
});
test("process restart resets an old cursor even if the new sequence has overtaken it", () => {
  const old = backend(); old.push("old"); const cursor = old.ctx.page("A").cursor;
  const fresh = backend(); fresh.push("new-one"); fresh.push("new-two");
  const page = fresh.ctx.page("A", cursor);
  assert.equal(page.reset, true); assert.deepEqual(plain(page.logs.map((e) => e.id)), ["new-one", "new-two"]);
});
test("legacy since query remains available and sequence query takes precedence", async () => {
  const b = backend(); b.push("first"); const first = b.ctx.page("A"); b.clock.now = 2000; b.push("second");
  const legacy = await b.ctx.route("/api/terminal/logs?server=A&since=1000");
  assert.deepEqual(plain(legacy.body.logs.map((e) => e.id)), ["second"]);
  const next = await b.ctx.route(`/api/terminal/logs?server=A&since=999999&cursor=${encodeURIComponent(first.cursor)}`);
  assert.deepEqual(plain(next.body.logs.map((e) => e.id)), ["second"]);
});
for (const cursor of ["", "bad", "epoch:-1", "epoch:1.5", "epoch:Infinity", "epoch:9007199254740992"]) {
  test(`invalid cursor ${JSON.stringify(cursor)} returns HTTP 400`, async () => {
    const b = backend(); const result = await b.ctx.route(`/api/terminal/logs?server=A&cursor=${encodeURIComponent(cursor)}`);
    assert.equal(result.status, 400);
  });
}
test("server clear rotates only its own epoch and resumes after its returned cursor", async () => {
  const b = backend(); b.push("old-a"); b.push("old-b", "B");
  const a = b.ctx.page("A"), other = b.ctx.page("B");
  const cleared = await b.ctx.route("/api/terminal/logs?server=A", "DELETE"); b.push("new-a");
  assert.equal(b.ctx.page("A", a.cursor).reset, true);
  assert.equal(b.ctx.page("B", other.cursor).reset, false);
  assert.deepEqual(plain(b.ctx.page("A", cleared.body.cursor).logs.map((e) => e.id)), ["new-a"]);
});
test("global clear resets stream epochs; retained history stays bounded", async () => {
  const b = backend(); b.push("old"); const old = b.ctx.page("A");
  await b.ctx.route("/api/terminal/logs", "DELETE");
  for (let i = 0; i < 25; i++) b.push(`new-${i}`);
  const next = b.ctx.page("A", old.cursor);
  assert.equal(next.reset, true); assert.equal(next.logs.length, 20); assert.equal(next.logs[0].id, "new-5");
});
test("frontend/backend integration preserves same-time and clock-rollback logs without duplicates", async () => {
  const b = backend(), f = frontend(async (url, opts) => (await b.ctx.route(url, opts?.method)).body);
  b.push("first"); await f.ctx.sync(); b.push("same-time"); await f.ctx.sync();
  b.clock.now = 100; b.push("clock-back"); await f.ctx.sync(); await f.ctx.sync();
  assert.deepEqual(f.ids(), ["first", "same-time", "clock-back"]);
});
test("frontend resets on backend restart and switching servers", async () => {
  let b = backend(); const f = frontend(async (url, opts) => (await b.ctx.route(url, opts?.method)).body);
  b.push("old"); await f.ctx.sync(); b = backend(); b.push("new"); await f.ctx.sync();
  assert.deepEqual(f.ids(), ["new"]);
  b.push("other", "B"); f.ctx.current = { name: "B" }; await f.ctx.sync(); assert.deepEqual(f.ids(), ["other"]);
  f.ctx.current = { name: "A" }; await f.ctx.sync(); assert.deepEqual(f.ids(), ["new"]);
});
test("clear invalidates an older pending poll and blocks ordinary polls until clear completes", async () => {
  const b = backend(), pending = [];
  const f = frontend((url, opts) => new Promise((resolve) => pending.push({ url, opts, resolve })));
  b.push("old"); const poll = f.ctx.sync(); const clear = f.ctx.clear();
  await f.ctx.sync(); assert.equal(pending.length, 2);
  pending[0].resolve((await b.ctx.route(pending[0].url)).body); await poll; assert.deepEqual(f.ids(), []);
  const response = await b.ctx.route(pending[1].url, pending[1].opts.method); pending[1].resolve(response.body); await clear;
  b.push("new"); const next = f.ctx.sync(); pending[2].resolve((await b.ctx.route(pending[2].url)).body); await next;
  assert.deepEqual(f.ids(), ["new"]);
});

test("empty pages advance the frontend cursor and do not hide the first log", async () => {
  const b = backend(), urls = [];
  const f = frontend(async (url) => { urls.push(url); return (await b.ctx.route(url)).body; });
  await f.ctx.sync(); assert.equal(typeof f.ctx.lastSyncCursor, "string");
  b.push("first"); await f.ctx.sync();
  assert.match(urls[1], /cursor=/); assert.deepEqual(f.ids(), ["first"]);
});
test("another client's server clear resets the panel without restoring deleted logs", async () => {
  const b = backend(), f = frontend(async (url, opts) => (await b.ctx.route(url, opts?.method)).body);
  b.push("deleted"); await f.ctx.sync(); await b.ctx.route("/api/terminal/logs?server=A", "DELETE");
  b.push("new"); await f.ctx.sync(); assert.deepEqual(f.ids(), ["new"]);
});
test("failed polls preserve the cursor and the next poll recovers all retained logs", async () => {
  const b = backend(); let fail = false;
  const f = frontend(async (url) => { if (fail) throw new Error("network"); return (await b.ctx.route(url)).body; });
  b.push("first"); await f.ctx.sync(); const cursor = f.ctx.lastSyncCursor;
  b.push("pending"); fail = true; await f.ctx.sync(); assert.equal(f.ctx.lastSyncCursor, cursor);
  fail = false; await f.ctx.sync(); assert.deepEqual(f.ids(), ["first", "pending"]);
});
test("sequence cursor is returned and accepted over real local HTTP", async (t) => {
  const b = backend(); const server = http.createServer(async (req, res) => {
    const result = await b.ctx.route(req.url, req.method);
    res.writeHead(result.status, { "Content-Type": "application/json" }); res.end(JSON.stringify(result.body));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = `http://127.0.0.1:${server.address().port}/api/terminal/logs?server=A`;
  b.push("first"); const first = await (await fetch(base)).json(); b.push("second");
  const next = await (await fetch(base + "&cursor=" + encodeURIComponent(first.cursor))).json();
  assert.deepEqual(next.logs.map((entry) => entry.id), ["second"]); assert.equal(next.reset, false);
});
